/**
 * Pure zero-import Document Audio Overviews, Inline Audio Buttons, WebVTT Block Sync,
 * Voice Dictation Command Parser, CloudSafe Meta Inspection, and Audience Cache Key
 * Engine for Plate MIT, Pro (`@plate-pro/doc-audio`), and Business (`policy.docAudio`).
 *
 * Strictly 0 imports, ES2023 + DOM, `"types": []`, 5-way SHA-256 byte-identical across:
 * - apps/www/src/registry/lib/doc-audio-engine.ts
 * - api/pro/registry/doc-audio/doc-audio-engine.ts
 * - business/src/registry/security-kernel/doc-audio-engine.ts
 * - private-apps/agent/src/server/plate-security/security-kernel/doc-audio-engine.ts
 * - private-apps/paper/src/server/plate-security/security-kernel/doc-audio-engine.ts
 */

export const AUDIO_BUTTON_TYPE = 'audioButton' as const;

export const AUDIO_BUTTON_ALLOWED_KEYS = [
  'children',
  'id',
  'label',
  'mode',
  'speed',
  'targetTabId',
  'type',
  'voiceStyle',
] as const;

const AUDIO_BUTTON_ALLOWED_KEY_SET = new Set<string>(AUDIO_BUTTON_ALLOWED_KEYS);

export const DOC_AUDIO_MODES = ['read-aloud', 'summary', 'overview'] as const;
export type DocAudioMode = (typeof DOC_AUDIO_MODES)[number];
const DOC_AUDIO_MODE_SET = new Set<string>(DOC_AUDIO_MODES);

export const DOC_AUDIO_VOICE_STYLES = [
  'narrator',
  'educator',
  'explainer',
  'coach',
  'persuader',
  'motivator',
] as const;
export type DocAudioVoiceStyle = (typeof DOC_AUDIO_VOICE_STYLES)[number];
const DOC_AUDIO_VOICE_STYLE_SET = new Set<string>(DOC_AUDIO_VOICE_STYLES);

export type DocAudioSpeakerRole = 'analyst' | 'host';
export type DocAudioProviderLocality = 'cloud' | 'local';

export const DOC_AUDIO_MAX_LABEL_CHARS = 120;
export const DOC_AUDIO_MAX_TAB_ID_CHARS = 128;
export const DOC_AUDIO_MAX_TEXT_CHARS = 100_000;
export const DOC_AUDIO_MAX_OVERVIEW_TURNS = 24;
export const DOC_AUDIO_MAX_VTT_CUES = 2000;
export const DOC_AUDIO_MIN_SPEED = 0.5;
export const DOC_AUDIO_MAX_SPEED = 2;
export const DOC_AUDIO_DEFAULT_WPM = 165;

const TAB_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;
const ZERO_WIDTH_AND_BIDI_RE =
  /[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g;

const NON_SPOKEN_BLOCK_TYPES = new Set<string>([
  'audio',
  AUDIO_BUTTON_TYPE,
  'documentTab',
  'documentTabMain',
  'file',
  'hr',
  'image',
  'mediaEmbed',
  'sectionBreak',
  'tableOfCaptions',
  'toc',
  'video',
]);

const SKIPPED_INLINE_TYPES = new Set<string>([
  AUDIO_BUTTON_TYPE,
  'actionButton',
  'audio',
  'file',
  'image',
  'video',
]);

export type DocAudioRootedDocument =
  | ReadonlyArray<Record<string, unknown>>
  | Readonly<{
      children: ReadonlyArray<Record<string, unknown>>;
      meta?: Readonly<Record<string, unknown>>;
      roots?: Readonly<Record<string, ReadonlyArray<Record<string, unknown>>>>;
    }>;

export interface DocSpeechBlock {
  readonly blockId: string;
  readonly blockIndex: number;
  readonly estimatedDurationMs: number;
  readonly kind: 'heading' | 'list-item' | 'paragraph' | 'quote' | 'table-row';
  readonly rootKey: string;
  readonly tabId: string | null;
  readonly text: string;
}

export interface ExtractDocSpeechOptions {
  readonly excludeBlockTypes?: readonly string[];
  readonly maxTextChars?: number;
  readonly rootKeys?: readonly string[];
  readonly speed?: number;
  readonly tabId?: string | null;
  readonly wpm?: number;
}

export interface AudioOverviewTurn {
  readonly estimatedDurationMs: number;
  readonly rootKey: string;
  readonly sourceBlockIds: readonly string[];
  readonly speaker: DocAudioSpeakerRole;
  readonly speakerName: string;
  readonly text: string;
  readonly turnId: string;
}

export interface PlanAudioOverviewOptions {
  readonly analystName?: string;
  readonly hostName?: string;
  readonly maxTurns?: number;
  readonly speed?: number;
  readonly title?: string;
  readonly wpm?: number;
}

export interface DocAudioCueTimingInput {
  readonly blockId: string;
  readonly durationMs: number;
  readonly rootKey: string;
  readonly sourceBlockIds?: readonly string[];
  readonly speaker?: DocAudioSpeakerRole;
  readonly speakerName?: string;
  readonly text: string;
}

export interface DocAudioVttCue {
  readonly blockId: string;
  readonly cueId: string;
  readonly endMs: number;
  readonly rootKey: string;
  readonly sourceBlockIds: readonly string[];
  readonly speaker?: DocAudioSpeakerRole;
  readonly speakerName?: string;
  readonly startMs: number;
  readonly text: string;
}

export interface AudioButtonProps {
  readonly label: string;
  readonly mode: DocAudioMode;
  readonly speed?: number;
  readonly targetTabId?: string;
  readonly voiceStyle?: DocAudioVoiceStyle;
}

export interface AudioButtonNode extends AudioButtonProps {
  readonly children: readonly [{ readonly text: '' }];
  readonly id?: string;
  readonly type: typeof AUDIO_BUTTON_TYPE;
}

export interface ExtractedAudioButton {
  readonly forbiddenKeys: readonly string[];
  readonly label: string;
  readonly mode: string;
  readonly node: Readonly<Record<string, unknown>>;
  readonly path: readonly number[];
  readonly rootKey: string;
  readonly targetTabId?: string;
}

export interface DocAudioManifestSegment {
  readonly audioPath: string;
  readonly audioSha256: string;
  readonly blockId: string;
  readonly durationMs: number;
  readonly endMs: number;
  readonly index: number;
  readonly rootKey: string;
  readonly sourceBlockIds: readonly string[];
  readonly speaker?: DocAudioSpeakerRole;
  readonly speakerName?: string;
  readonly startMs: number;
}

export interface DocAudioPlaybackManifest {
  readonly audioSha256: string;
  readonly cacheKey: string;
  readonly contentType: string;
  readonly generationId: string;
  readonly mode: DocAudioMode;
  readonly segments: readonly DocAudioManifestSegment[];
  readonly totalDurationMs: number;
  readonly vttPath: string;
  readonly vttSha256: string;
}

export type VoiceDictationAction =
  | Readonly<{ kind: 'control'; command: 'pause' | 'stop' }>
  | Readonly<{ kind: 'delete-last-word' }>
  | Readonly<{ kind: 'insert-text'; text: string }>
  | Readonly<{ kind: 'new-line' }>
  | Readonly<{ kind: 'new-paragraph' }>
  | Readonly<{ kind: 'punctuation'; text: string }>
  | Readonly<{
      blockType: 'h1' | 'h2' | 'h3' | 'ol' | 'p' | 'ul';
      kind: 'set-block';
    }>
  | Readonly<{
      kind: 'toggle-mark';
      mark: 'bold' | 'italic' | 'strikethrough' | 'underline';
    }>
  | Readonly<{ kind: 'undo' }>;

export interface DocAudioScrubResult {
  readonly categories: readonly string[];
  readonly redactions: number;
  readonly text: string;
}

export interface DocAudioCacheKeyInput {
  readonly audienceFingerprintSha256: string;
  readonly blockIdsDigestSha256: string;
  readonly docId: string;
  readonly mode: DocAudioMode;
  readonly policyVersion: string;
  readonly projectedScriptSha256: string;
  readonly providerId: string;
  readonly spaceId: string;
  readonly speed: number;
  readonly tabId: string;
  readonly tenantId: string;
  readonly voiceStyle: DocAudioVoiceStyle;
}

export interface ScrubAudioButtonsOptions {
  readonly allowedTabIds?: ReadonlySet<string> | null;
  readonly hasTabsManifest: boolean;
  readonly redactTextPatterns?: readonly RegExp[];
}

export interface ScrubAudioButtonsResult {
  readonly nodes: Array<Record<string, unknown>>;
  readonly removed: number;
  readonly scrubbedLabels: number;
}

export interface DocAudioMetaCloudSafeResult {
  readonly allowed: boolean;
  readonly malformed: boolean;
  readonly reason?: string;
}

export const isDocAudioMode = (value: unknown): value is DocAudioMode =>
  typeof value === 'string' && DOC_AUDIO_MODE_SET.has(value);

export const isDocAudioVoiceStyle = (
  value: unknown
): value is DocAudioVoiceStyle =>
  typeof value === 'string' && DOC_AUDIO_VOICE_STYLE_SET.has(value);

export const clampDocAudioSpeed = (value: unknown): number => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 1;
  const clamped = Math.min(
    DOC_AUDIO_MAX_SPEED,
    Math.max(DOC_AUDIO_MIN_SPEED, value)
  );
  return Math.round(clamped * 100) / 100;
};

export const isValidDocAudioTabId = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= DOC_AUDIO_MAX_TAB_ID_CHARS &&
  TAB_ID_RE.test(value);

export const normalizeDocAudioText = (value: string): string =>
  value
    .normalize('NFKC')
    .replaceAll(ZERO_WIDTH_AND_BIDI_RE, '')
    .replace(/\s+/g, ' ')
    .trim();

export const inspectAudioButtonForbiddenKeys = (
  node: Readonly<Record<string, unknown>>
): readonly string[] => {
  const forbidden: string[] = [];
  for (const key of Object.keys(node)) {
    if (!AUDIO_BUTTON_ALLOWED_KEY_SET.has(key)) {
      forbidden.push(key);
    }
  }
  return forbidden.sort();
};

export const sanitizeAudioButtonProps = (
  raw: Readonly<Record<string, unknown>>
): AudioButtonProps => {
  const rawLabel =
    typeof raw.label === 'string'
      ? normalizeDocAudioText(raw.label).slice(0, DOC_AUDIO_MAX_LABEL_CHARS)
      : '';
  const mode: DocAudioMode = isDocAudioMode(raw.mode) ? raw.mode : 'summary';
  const defaultLabel =
    mode === 'overview'
      ? 'Play Audio Overview'
      : mode === 'read-aloud'
        ? 'Listen to this tab'
        : 'Play Audio Summary';
  const label = rawLabel || defaultLabel;
  const voiceStyle: DocAudioVoiceStyle = isDocAudioVoiceStyle(raw.voiceStyle)
    ? raw.voiceStyle
    : 'narrator';
  const speed = clampDocAudioSpeed(raw.speed);
  const targetTabId = isValidDocAudioTabId(raw.targetTabId)
    ? raw.targetTabId
    : undefined;

  return {
    label,
    mode,
    speed,
    ...(targetTabId ? { targetTabId } : {}),
    voiceStyle,
  };
};

export const createAudioButtonNode = (
  props: Partial<AudioButtonProps> & { readonly id?: string } = {}
): AudioButtonNode => {
  const sanitized = sanitizeAudioButtonProps(props);
  return {
    ...sanitized,
    ...(typeof props.id === 'string' && props.id.trim()
      ? { id: props.id.trim().slice(0, 64) }
      : {}),
    children: [{ text: '' }],
    type: AUDIO_BUTTON_TYPE,
  };
};

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const collectSpokenText = (node: unknown): string => {
  if (!isPlainRecord(node)) return '';
  if (typeof node.text === 'string') {
    return node.text;
  }
  const type = typeof node.type === 'string' ? node.type : '';
  if (type && SKIPPED_INLINE_TYPES.has(type)) return '';
  const { children } = node;
  if (!Array.isArray(children)) return '';
  let out = '';
  for (const child of children) {
    const piece = collectSpokenText(child);
    if (piece) out += piece;
  }
  return out;
};

const classifyBlockKind = (
  type: string
): 'heading' | 'list-item' | 'paragraph' | 'quote' | 'table-row' => {
  if (type === 'heading' || /^h[1-6]$/.test(type)) return 'heading';
  if (type === 'blockquote') return 'quote';
  if (type === 'tableRow' || type === 'tr') return 'table-row';
  if (
    type === 'listItem' ||
    type === 'li' ||
    type === 'lic' ||
    type === 'taskItem'
  ) {
    return 'list-item';
  }
  return 'paragraph';
};

export const estimateSpeechDurationMs = (
  text: string,
  speed = 1,
  wpm = DOC_AUDIO_DEFAULT_WPM
): number => {
  const normalized = normalizeDocAudioText(text);
  if (!normalized) return 0;
  const words = normalized.split(' ').filter(Boolean).length;
  const effectiveSpeed = clampDocAudioSpeed(speed);
  const safeWpm = Math.max(60, Math.min(350, wpm));
  const ms = Math.round((words / (safeWpm * effectiveSpeed)) * 60_000);
  return Math.max(650, ms);
};

const normalizeDocumentRoots = (
  doc: DocAudioRootedDocument
): Readonly<{
  children: ReadonlyArray<Record<string, unknown>>;
  roots: Readonly<Record<string, ReadonlyArray<Record<string, unknown>>>>;
}> => {
  if (!doc || typeof doc !== 'object') {
    return { children: [], roots: {} };
  }
  if (Array.isArray(doc)) {
    return { children: doc, roots: {} };
  }
  const rooted = doc as Readonly<{
    children?: ReadonlyArray<Record<string, unknown>>;
    roots?: Readonly<Record<string, ReadonlyArray<Record<string, unknown>>>>;
  }>;
  return {
    children: Array.isArray(rooted.children) ? rooted.children : [],
    roots: isPlainRecord(rooted.roots) ? rooted.roots : {},
  };
};

const resolveOrderedRootKeys = (
  normalized: Readonly<{
    children: ReadonlyArray<Record<string, unknown>>;
    roots: Readonly<Record<string, ReadonlyArray<Record<string, unknown>>>>;
  }>,
  options?: ExtractDocSpeechOptions
): ReadonlyArray<{
  readonly rootKey: string;
  readonly tabId: string | null;
}> => {
  if (options?.rootKeys && options.rootKeys.length > 0) {
    return options.rootKeys.map((rootKey) => ({
      rootKey,
      tabId:
        rootKey === 'main'
          ? 'main'
          : rootKey.startsWith('tab:')
            ? rootKey.slice(4)
            : null,
    }));
  }

  if (options?.tabId) {
    if (options.tabId === 'main') {
      return [{ rootKey: 'main', tabId: 'main' }];
    }
    const tabRoot = `tab:${options.tabId}`;
    if (Array.isArray(normalized.roots[tabRoot])) {
      return [{ rootKey: tabRoot, tabId: options.tabId }];
    }
    return [];
  }

  const ordered: Array<{
    readonly rootKey: string;
    readonly tabId: string | null;
  }> = [];
  const manifest = normalized.roots['doc-tabs'];
  if (Array.isArray(manifest) && manifest.length > 0) {
    const seen = new Set<string>();
    const walkManifest = (nodes: readonly unknown[]): void => {
      for (const raw of nodes) {
        if (!isPlainRecord(raw)) continue;
        if (raw.type === 'documentTabMain' && !seen.has('main')) {
          seen.add('main');
          ordered.push({ rootKey: 'main', tabId: 'main' });
        } else if (raw.type === 'documentTab') {
          const tabId = typeof raw.tabId === 'string' ? raw.tabId : '';
          const childRoots = isPlainRecord(raw.childRoots)
            ? raw.childRoots
            : null;
          const contentRoot =
            childRoots && typeof childRoots.content === 'string'
              ? childRoots.content
              : tabId
                ? `tab:${tabId}`
                : '';
          if (
            tabId &&
            contentRoot &&
            Array.isArray(normalized.roots[contentRoot]) &&
            !seen.has(contentRoot)
          ) {
            seen.add(contentRoot);
            ordered.push({ rootKey: contentRoot, tabId });
          }
        }
        if (Array.isArray(raw.children)) {
          walkManifest(raw.children);
        }
      }
    };
    walkManifest(manifest);
    return ordered;
  }

  return [{ rootKey: 'main', tabId: null }];
};

/**
 * Extracts ordered, speakable blocks from an ALREADY-PROJECTED rooted document.
 * Block indices are derived strictly post-projection so hidden tabs or blocks
 * never shift indices or leak existence.
 */
export const extractDocSpeechBlocks = (
  doc: DocAudioRootedDocument,
  options?: ExtractDocSpeechOptions
): readonly DocSpeechBlock[] => {
  const normalized = normalizeDocumentRoots(doc);
  const speed = clampDocAudioSpeed(options?.speed ?? 1);
  const wpm = options?.wpm ?? DOC_AUDIO_DEFAULT_WPM;
  const maxTextChars = Math.max(
    1,
    Math.min(
      DOC_AUDIO_MAX_TEXT_CHARS,
      options?.maxTextChars ?? DOC_AUDIO_MAX_TEXT_CHARS
    )
  );
  const excluded = new Set<string>(NON_SPOKEN_BLOCK_TYPES);
  if (options?.excludeBlockTypes) {
    for (const t of options.excludeBlockTypes) excluded.add(t);
  }

  const rootTargets = resolveOrderedRootKeys(normalized, options);
  const blocks: DocSpeechBlock[] = [];
  let charBudget = maxTextChars;

  const emitNode = (
    node: Record<string, unknown>,
    rootKey: string,
    tabId: string | null,
    topIndex: number
  ): void => {
    if (charBudget <= 0) return;
    const type = typeof node.type === 'string' ? node.type : 'paragraph';
    if (excluded.has(type)) return;

    if (type === 'table' && Array.isArray(node.children)) {
      for (let r = 0; r < node.children.length; r++) {
        const row = node.children[r];
        if (!isPlainRecord(row)) continue;
        const cells = Array.isArray(row.children)
          ? row.children
              .map((cell) => normalizeDocAudioText(collectSpokenText(cell)))
              .filter(Boolean)
          : [];
        if (cells.length === 0) continue;
        const rowText = cells.join(', ').slice(0, charBudget);
        if (!rowText) continue;
        charBudget -= rowText.length;
        const blockId =
          typeof row.id === 'string' && row.id.trim()
            ? row.id.trim()
            : typeof node.id === 'string' && node.id.trim()
              ? `${node.id.trim()}:r${r}`
              : `${rootKey}:${topIndex}:r${r}`;
        blocks.push({
          blockId,
          blockIndex: blocks.length,
          estimatedDurationMs: estimateSpeechDurationMs(rowText, speed, wpm),
          kind: 'table-row',
          rootKey,
          tabId,
          text: rowText,
        });
      }
      return;
    }

    if (
      (type === 'columnGroup' ||
        type === 'column' ||
        type === 'callout' ||
        type === 'toggle' ||
        type === 'inlineTabGroup' ||
        type === 'inlineTabItem' ||
        type === 'aiBlock') &&
      Array.isArray(node.children)
    ) {
      for (const child of node.children) {
        if (isPlainRecord(child)) {
          emitNode(child, rootKey, tabId, topIndex);
        }
      }
      return;
    }

    const rawText = normalizeDocAudioText(collectSpokenText(node));
    if (!rawText) return;
    const text = rawText.slice(0, charBudget);
    charBudget -= text.length;
    const blockId =
      typeof node.id === 'string' && node.id.trim()
        ? node.id.trim()
        : `${rootKey}:${topIndex}`;
    blocks.push({
      blockId,
      blockIndex: blocks.length,
      estimatedDurationMs: estimateSpeechDurationMs(text, speed, wpm),
      kind: classifyBlockKind(type),
      rootKey,
      tabId,
      text,
    });
  };

  for (const target of rootTargets) {
    const nodes =
      target.rootKey === 'main'
        ? normalized.children
        : (normalized.roots[target.rootKey] ?? []);
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      if (isPlainRecord(node)) {
        emitNode(node, target.rootKey, target.tabId, i);
      }
    }
  }

  return blocks;
};

/**
 * Deterministic extractive summary preserving source block IDs for zero-server
 * "Play Audio Summary" fallback and testing.
 */
export const summarizeSpeechBlocks = (
  blocks: readonly DocSpeechBlock[],
  options?: { readonly maxBlocks?: number }
): readonly DocSpeechBlock[] => {
  if (blocks.length === 0) return [];
  const maxBlocks = Math.max(1, Math.min(8, options?.maxBlocks ?? 4));
  if (blocks.length <= maxBlocks) return blocks;

  const picked: DocSpeechBlock[] = [];
  const seen = new Set<string>();
  const add = (block: DocSpeechBlock | undefined): void => {
    if (!block || seen.has(block.blockId) || picked.length >= maxBlocks) return;
    seen.add(block.blockId);
    picked.push(block);
  };

  // Lead heading / opening block
  add(blocks[0]);
  // Prioritize headings + first substantive non-heading paragraph
  for (const block of blocks) {
    if (block.kind === 'heading' && picked.length < maxBlocks - 1) {
      add(block);
    }
  }
  for (const block of blocks) {
    if (block.kind !== 'heading' && block.text.length >= 24) {
      add(block);
    }
  }
  for (const block of blocks) {
    add(block);
  }

  return picked
    .sort((a, b) => a.blockIndex - b.blockIndex)
    .map((block, index) => ({ ...block, blockIndex: index }));
};

/**
 * Deterministic 2-speaker Audio Overview script planner (NotebookLM style)
 * mapping every spoken turn back to canonical `sourceBlockIds`.
 */
export const planAudioOverviewScript = (
  blocks: readonly DocSpeechBlock[],
  options?: PlanAudioOverviewOptions
): readonly AudioOverviewTurn[] => {
  if (blocks.length === 0) return [];
  const hostName = normalizeDocAudioText(options?.hostName ?? 'Alex') || 'Alex';
  const analystName =
    normalizeDocAudioText(options?.analystName ?? 'Maya') || 'Maya';
  const maxTurns = Math.max(
    2,
    Math.min(DOC_AUDIO_MAX_OVERVIEW_TURNS, options?.maxTurns ?? 8)
  );
  const speed = clampDocAudioSpeed(options?.speed ?? 1);
  const wpm = options?.wpm ?? DOC_AUDIO_DEFAULT_WPM;
  const title =
    normalizeDocAudioText(options?.title ?? '') ||
    (blocks[0]?.kind === 'heading' ? blocks[0].text : 'this document');

  const summaryBlocks = summarizeSpeechBlocks(blocks, {
    maxBlocks: Math.max(2, Math.min(6, maxTurns - 2)),
  });

  const turns: AudioOverviewTurn[] = [];
  const firstRoot = summaryBlocks[0]?.rootKey ?? 'main';

  const pushTurn = (
    speaker: DocAudioSpeakerRole,
    text: string,
    sourceBlockIds: readonly string[],
    rootKey: string
  ): void => {
    if (turns.length >= maxTurns) return;
    const clean = normalizeDocAudioText(text);
    if (!clean) return;
    const speakerName = speaker === 'host' ? hostName : analystName;
    turns.push({
      estimatedDurationMs: estimateSpeechDurationMs(clean, speed, wpm),
      rootKey,
      sourceBlockIds,
      speaker,
      speakerName,
      text: clean,
      turnId: `turn-${String(turns.length + 1).padStart(2, '0')}`,
    });
  };

  const firstSummaryBlock = summaryBlocks[0];
  if (!firstSummaryBlock) return [];
  pushTurn(
    'host',
    `Welcome to the audio overview of ${title}. Let's walk through the key points in order.`,
    [firstSummaryBlock.blockId],
    firstRoot
  );

  for (
    let i = 0;
    i < summaryBlocks.length && turns.length < maxTurns - 1;
    i++
  ) {
    const block = summaryBlocks[i];
    if (!block) continue;
    const speaker: DocAudioSpeakerRole = i % 2 === 0 ? 'analyst' : 'host';
    const leadIn =
      block.kind === 'heading'
        ? speaker === 'analyst'
          ? `Starting with ${block.text}.`
          : `Next up is ${block.text}.`
        : speaker === 'analyst'
          ? `Here is the core detail: ${block.text}`
          : `And to build on that: ${block.text}`;
    pushTurn(speaker, leadIn, [block.blockId], block.rootKey);
  }

  const lastBlock = summaryBlocks.at(-1) ?? firstSummaryBlock;
  pushTurn(
    turns.length % 2 === 0 ? 'host' : 'analyst',
    `That wraps the key highlights across ${summaryBlocks.length} sections of ${title}.`,
    summaryBlocks.map((b) => b.blockId),
    lastBlock.rootKey
  );

  return turns;
};

export const escapeWebVttText = (value: string): string =>
  value
    .replaceAll('\r\n', ' ')
    .replaceAll('\r', ' ')
    .replaceAll('\n', ' ')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('-->', '--&gt;')
    .trim();

export const unescapeWebVttText = (value: string): string =>
  value
    .replaceAll('--&gt;', '-->')
    .replaceAll('&gt;', '>')
    .replaceAll('&lt;', '<')
    .replaceAll('&amp;', '&');

const formatVttTimestamp = (ms: number): string => {
  const safe = Math.max(0, Math.round(ms));
  const hours = Math.floor(safe / 3_600_000);
  const mins = Math.floor((safe % 3_600_000) / 60_000);
  const secs = Math.floor((safe % 60_000) / 1000);
  const millis = safe % 1000;
  return `${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(millis).padStart(3, '0')}`;
};

const parseVttTimestamp = (raw: string): number | null => {
  const match = /^(\d{2,}):([0-5]\d):([0-5]\d)\.(\d{3})$/.exec(raw.trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const mins = Number(match[2]);
  const secs = Number(match[3]);
  const millis = Number(match[4]);
  if (
    !Number.isSafeInteger(hours) ||
    !Number.isSafeInteger(mins) ||
    !Number.isSafeInteger(secs) ||
    !Number.isSafeInteger(millis)
  ) {
    return null;
  }
  return hours * 3_600_000 + mins * 60_000 + secs * 1000 + millis;
};

const sanitizeMetaToken = (value: string): string =>
  value.replace(/[^a-zA-Z0-9._:-]/g, '_').slice(0, 128);

export const buildDocAudioCuesFromSegments = (
  segments: readonly DocAudioCueTimingInput[]
): readonly DocAudioVttCue[] => {
  const cues: DocAudioVttCue[] = [];
  let cursorMs = 0;
  const limit = Math.min(segments.length, DOC_AUDIO_MAX_VTT_CUES);
  for (let i = 0; i < limit; i++) {
    const seg = segments[i];
    if (!seg) continue;
    const durationMs = Math.max(100, Math.round(seg.durationMs));
    const startMs = cursorMs;
    const endMs = startMs + durationMs;
    cursorMs = endMs;
    const sourceBlockIds =
      seg.sourceBlockIds && seg.sourceBlockIds.length > 0
        ? seg.sourceBlockIds
        : [seg.blockId];
    cues.push({
      blockId: seg.blockId,
      cueId: `cue-${String(i + 1).padStart(4, '0')}`,
      endMs,
      rootKey: seg.rootKey,
      sourceBlockIds,
      ...(seg.speaker ? { speaker: seg.speaker } : {}),
      ...(seg.speakerName ? { speakerName: seg.speakerName } : {}),
      startMs,
      text: normalizeDocAudioText(seg.text),
    });
  }
  return cues;
};

export const buildDocAudioVtt = (cues: readonly DocAudioVttCue[]): string => {
  const lines: string[] = ['WEBVTT', ''];
  const limit = Math.min(cues.length, DOC_AUDIO_MAX_VTT_CUES);
  for (let i = 0; i < limit; i++) {
    const cue = cues[i];
    if (!cue) continue;
    const cueId = `cue-${String(i + 1).padStart(4, '0')}`;
    const safeRoot = sanitizeMetaToken(cue.rootKey || 'main');
    const safeBlock = sanitizeMetaToken(cue.blockId);
    const safeSources = (
      cue.sourceBlockIds.length > 0 ? cue.sourceBlockIds : [cue.blockId]
    )
      .map(sanitizeMetaToken)
      .join(',');
    const speakerTag = cue.speaker
      ? ` speaker=${cue.speaker} speakerName=${sanitizeMetaToken(cue.speakerName ?? cue.speaker)}`
      : '';
    lines.push(
      `NOTE audio-cue root=${safeRoot} block=${safeBlock} sources=${safeSources}${speakerTag}`
    );
    lines.push('');
    lines.push(cueId);
    lines.push(
      `${formatVttTimestamp(cue.startMs)} --> ${formatVttTimestamp(cue.endMs)}`
    );
    lines.push(escapeWebVttText(cue.text));
    lines.push('');
  }
  return lines.join('\n');
};

export const parseDocAudioVtt = (vtt: string): readonly DocAudioVttCue[] => {
  const normalized = vtt.replaceAll('\r\n', '\n').replaceAll('\r', '\n');
  const firstLine = normalized.split('\n', 1)[0]?.trim() ?? '';
  if (!firstLine.startsWith('WEBVTT')) {
    return [];
  }

  const rawBlocks = normalized.split(/\n{2,}/);
  const cues: DocAudioVttCue[] = [];
  let pendingMeta: {
    blockId?: string;
    rootKey?: string;
    sourceBlockIds?: string[];
    speaker?: DocAudioSpeakerRole;
    speakerName?: string;
  } | null = null;
  let lastEndMs = 0;

  for (let i = 1; i < rawBlocks.length; i++) {
    if (cues.length >= DOC_AUDIO_MAX_VTT_CUES) break;
    const block = (rawBlocks[i] ?? '').trim();
    if (!block) continue;

    if (block.startsWith('NOTE audio-cue ')) {
      const tokens = block.slice('NOTE audio-cue '.length).split(/\s+/);
      const parsed: {
        blockId?: string;
        rootKey?: string;
        sourceBlockIds?: string[];
        speaker?: DocAudioSpeakerRole;
        speakerName?: string;
      } = {};
      for (const token of tokens) {
        const eq = token.indexOf('=');
        if (eq <= 0) continue;
        const k = token.slice(0, eq);
        const v = token.slice(eq + 1);
        if (k === 'root') parsed.rootKey = v;
        else if (k === 'block') parsed.blockId = v;
        else if (k === 'sources') {
          parsed.sourceBlockIds = v.split(',').filter(Boolean);
        } else if (k === 'speaker' && (v === 'host' || v === 'analyst')) {
          parsed.speaker = v;
        } else if (k === 'speakerName') {
          parsed.speakerName = v;
        }
      }
      pendingMeta = parsed;
      continue;
    }

    if (
      block.startsWith('NOTE') ||
      block.startsWith('STYLE') ||
      block.startsWith('REGION')
    ) {
      pendingMeta = null;
      continue;
    }

    const lines = block.split('\n');
    const firstBlockLine = lines[0] ?? '';
    let timeLineIdx = 0;
    let cueId = `cue-${String(cues.length + 1).padStart(4, '0')}`;
    if (!firstBlockLine.includes('-->') && lines.length >= 2) {
      cueId = firstBlockLine.trim() || cueId;
      timeLineIdx = 1;
    }
    const timeLine = lines[timeLineIdx] ?? '';
    const arrowIdx = timeLine.indexOf('-->');
    if (arrowIdx === -1) {
      pendingMeta = null;
      continue;
    }

    const startRaw = timeLine.slice(0, arrowIdx).trim();
    const endRaw =
      timeLine
        .slice(arrowIdx + 3)
        .trim()
        .split(/\s+/, 1)[0] ?? '';
    const startMs = parseVttTimestamp(startRaw);
    const endMs = parseVttTimestamp(endRaw);
    if (
      startMs === null ||
      endMs === null ||
      endMs <= startMs ||
      startMs < lastEndMs
    ) {
      pendingMeta = null;
      continue;
    }
    lastEndMs = endMs;

    const text = unescapeWebVttText(
      lines
        .slice(timeLineIdx + 1)
        .join(' ')
        .trim()
    );
    const blockId = pendingMeta?.blockId || cueId;
    const rootKey = pendingMeta?.rootKey || 'main';
    const sourceBlockIds =
      pendingMeta?.sourceBlockIds && pendingMeta.sourceBlockIds.length > 0
        ? pendingMeta.sourceBlockIds
        : [blockId];

    cues.push({
      blockId,
      cueId,
      endMs,
      rootKey,
      sourceBlockIds,
      ...(pendingMeta?.speaker ? { speaker: pendingMeta.speaker } : {}),
      ...(pendingMeta?.speakerName
        ? { speakerName: pendingMeta.speakerName }
        : {}),
      startMs,
      text,
    });
    pendingMeta = null;
  }

  return cues;
};

export const findActiveAudioCue = (
  cues: readonly DocAudioVttCue[],
  positionMs: number
): DocAudioVttCue | null => {
  if (cues.length === 0 || !Number.isFinite(positionMs) || positionMs < 0) {
    return null;
  }
  for (const cue of cues) {
    if (positionMs >= cue.startMs && positionMs < cue.endMs) {
      return cue;
    }
  }
  const last = cues.at(-1);
  if (last && positionMs === last.endMs) return last;
  return null;
};

const VOICE_COMMAND_RULES: ReadonlyArray<{
  readonly action: VoiceDictationAction;
  readonly phrase: string;
}> = [
  { action: { blockType: 'h1', kind: 'set-block' }, phrase: 'apply heading 1' },
  {
    action: { blockType: 'h1', kind: 'set-block' },
    phrase: 'apply heading one',
  },
  { action: { blockType: 'h2', kind: 'set-block' }, phrase: 'apply heading 2' },
  {
    action: { blockType: 'h2', kind: 'set-block' },
    phrase: 'apply heading two',
  },
  { action: { blockType: 'h3', kind: 'set-block' }, phrase: 'apply heading 3' },
  {
    action: { blockType: 'h3', kind: 'set-block' },
    phrase: 'apply heading three',
  },
  {
    action: { blockType: 'p', kind: 'set-block' },
    phrase: 'apply normal text',
  },
  {
    action: { blockType: 'ul', kind: 'set-block' },
    phrase: 'create bulleted list',
  },
  { action: { blockType: 'ul', kind: 'set-block' }, phrase: 'bulleted list' },
  {
    action: { blockType: 'ol', kind: 'set-block' },
    phrase: 'create numbered list',
  },
  { action: { blockType: 'ol', kind: 'set-block' }, phrase: 'numbered list' },
  { action: { kind: 'new-paragraph' }, phrase: 'new paragraph' },
  { action: { kind: 'new-line' }, phrase: 'new line' },
  { action: { kind: 'punctuation', text: '!' }, phrase: 'exclamation point' },
  { action: { kind: 'punctuation', text: '!' }, phrase: 'exclamation mark' },
  { action: { kind: 'punctuation', text: '?' }, phrase: 'question mark' },
  { action: { kind: 'punctuation', text: ';' }, phrase: 'semicolon' },
  { action: { kind: 'punctuation', text: ':' }, phrase: 'colon' },
  { action: { kind: 'punctuation', text: ',' }, phrase: 'comma' },
  { action: { kind: 'punctuation', text: '.' }, phrase: 'period' },
  { action: { kind: 'delete-last-word' }, phrase: 'delete last word' },
  { action: { kind: 'toggle-mark', mark: 'bold' }, phrase: 'toggle bold' },
  { action: { kind: 'toggle-mark', mark: 'italic' }, phrase: 'toggle italic' },
  {
    action: { kind: 'toggle-mark', mark: 'underline' },
    phrase: 'toggle underline',
  },
  {
    action: { kind: 'toggle-mark', mark: 'strikethrough' },
    phrase: 'toggle strikethrough',
  },
  { action: { command: 'stop', kind: 'control' }, phrase: 'stop listening' },
  { action: { command: 'pause', kind: 'control' }, phrase: 'pause dictation' },
  { action: { kind: 'undo' }, phrase: 'undo that' },
];

const STANDALONE_VOICE_COMMANDS: Readonly<
  Record<string, VoiceDictationAction>
> = {
  bold: { kind: 'toggle-mark', mark: 'bold' },
  'heading 1': { blockType: 'h1', kind: 'set-block' },
  'heading 2': { blockType: 'h2', kind: 'set-block' },
  'heading 3': { blockType: 'h3', kind: 'set-block' },
  italic: { kind: 'toggle-mark', mark: 'italic' },
  italics: { kind: 'toggle-mark', mark: 'italic' },
  strikethrough: { kind: 'toggle-mark', mark: 'strikethrough' },
  underline: { kind: 'toggle-mark', mark: 'underline' },
  undo: { kind: 'undo' },
};

const isWordBoundaryChar = (ch: string | undefined): boolean =>
  !ch || /[\s.,!?;:()[\]"'/-]/.test(ch);

/**
 * Parses continuous spoken dictation into ordered literal text insertions,
 * punctuation, block/mark formatting actions, and dictation controls.
 */
export const parseVoiceDictationInput = (
  transcript: string
): readonly VoiceDictationAction[] => {
  const clean = normalizeDocAudioText(transcript);
  if (!clean) return [];

  const lowerFull = clean.toLowerCase();
  const standalone = STANDALONE_VOICE_COMMANDS[lowerFull];
  if (standalone) return [standalone];

  const actions: VoiceDictationAction[] = [];
  let cursor = 0;
  let buffer = '';

  const flushBuffer = (): void => {
    const trimmed = buffer.trim();
    if (trimmed) {
      actions.push({ kind: 'insert-text', text: trimmed });
    }
    buffer = '';
  };

  while (cursor < clean.length) {
    let matched: {
      readonly action: VoiceDictationAction;
      readonly len: number;
    } | null = null;

    if (isWordBoundaryChar(clean[cursor - 1])) {
      for (const rule of VOICE_COMMAND_RULES) {
        const end = cursor + rule.phrase.length;
        if (
          end <= clean.length &&
          lowerFull.slice(cursor, end) === rule.phrase &&
          isWordBoundaryChar(clean[end])
        ) {
          matched = { action: rule.action, len: rule.phrase.length };
          break;
        }
      }
    }

    if (matched) {
      flushBuffer();
      actions.push(matched.action);
      cursor += matched.len;
      while (cursor < clean.length && clean[cursor] === ' ') cursor += 1;
    } else {
      buffer += clean[cursor];
      cursor += 1;
    }
  }

  flushBuffer();
  return actions;
};

const luhnCheck = (digits: string): boolean => {
  if (digits.length < 13 || digits.length > 19) return false;
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (d < 0 || d > 9) return false;
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
};

const ibanMod97Check = (raw: string): boolean => {
  const compact = raw.replace(/\s+/g, '').toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(compact)) return false;
  const rearranged = compact.slice(4) + compact.slice(0, 4);
  let remainder = 0;
  for (let i = 0; i < rearranged.length; i++) {
    const code = rearranged.charCodeAt(i);
    if (code >= 48 && code <= 57) {
      remainder = (remainder * 10 + (code - 48)) % 97;
    } else if (code >= 65 && code <= 90) {
      const num = code - 55;
      remainder = (remainder * 100 + num) % 97;
    } else {
      return false;
    }
  }
  return remainder === 1;
};

const SSN_RE = /\b(?!000|666|9\d\d)\d{3}-(?!00)\d{2}-(?!0000)\d{4}\b/g;
const CARD_CANDIDATE_RE = /\b(?:\d[ -]?){13,19}\b/g;
const IBAN_CANDIDATE_RE = /\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]){11,30}\b/g;
const EMAIL_RE = /\b[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}\b/g;
const PHONE_RE =
  /(?:\+?\d{1,3}[\s.-]?)?(?:\(\d{3}\)|\d{3})[\s.-]\d{3}[\s.-]\d{4}\b/g;
const SECRET_TOKEN_RE =
  /\b(?:sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|Bearer\s+[A-Za-z0-9._~+/-]{16,})\b/g;

/**
 * Deterministic pre-egress PII and secret scrubber replacing secrets with
 * fixed category tokens so secret length never leaks into TTS payloads.
 */
export const scrubDocAudioText = (
  text: string,
  customPatterns?: readonly RegExp[]
): DocAudioScrubResult => {
  let current = text.normalize('NFKC').replaceAll(ZERO_WIDTH_AND_BIDI_RE, '');
  let redactions = 0;
  const categories = new Set<string>();

  const applyRegex = (re: RegExp, token: string, category: string): void => {
    const cloned = new RegExp(
      re.source,
      re.flags.includes('g') ? re.flags : `${re.flags}g`
    );
    current = current.replace(cloned, () => {
      redactions += 1;
      categories.add(category);
      return token;
    });
  };

  applyRegex(SECRET_TOKEN_RE, '[REDACTED_SECRET]', 'secret');
  applyRegex(SSN_RE, '[REDACTED_SSN]', 'ssn');

  current = current.replace(CARD_CANDIDATE_RE, (match) => {
    const digits = match.replace(/[\s-]/g, '');
    if (!luhnCheck(digits)) return match;
    redactions += 1;
    categories.add('credit-card');
    return '[REDACTED_CARD]';
  });

  current = current.replace(IBAN_CANDIDATE_RE, (match) => {
    if (!ibanMod97Check(match)) return match;
    redactions += 1;
    categories.add('iban');
    return '[REDACTED_IBAN]';
  });

  applyRegex(EMAIL_RE, '[REDACTED_EMAIL]', 'email');
  applyRegex(PHONE_RE, '[REDACTED_PHONE]', 'phone');

  if (customPatterns) {
    for (const pattern of customPatterns) {
      if (!(pattern instanceof RegExp)) continue;
      applyRegex(pattern, '[REDACTED_CUSTOM]', 'custom');
    }
  }

  return {
    categories: [...categories].sort(),
    redactions,
    text: current,
  };
};

export const canonicalizeDocAudioValue = (value: unknown): string => {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeDocAudioValue(item)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys
    .map((k) => `${JSON.stringify(k)}:${canonicalizeDocAudioValue(obj[k])}`)
    .join(',')}}`;
};

export const buildAudienceAudioCacheKeyMaterial = (
  input: DocAudioCacheKeyInput
): string =>
  canonicalizeDocAudioValue({
    audienceFingerprintSha256: input.audienceFingerprintSha256,
    blockIdsDigestSha256: input.blockIdsDigestSha256,
    docId: input.docId,
    mode: input.mode,
    policyVersion: input.policyVersion,
    projectedScriptSha256: input.projectedScriptSha256,
    providerId: input.providerId,
    spaceId: input.spaceId,
    speed: clampDocAudioSpeed(input.speed),
    tabId: input.tabId,
    tenantId: input.tenantId,
    voiceStyle: input.voiceStyle,
  });

export const extractAudioButtons = (
  doc: DocAudioRootedDocument
): readonly ExtractedAudioButton[] => {
  const normalized = normalizeDocumentRoots(doc);
  const found: ExtractedAudioButton[] = [];

  const walk = (
    nodes: readonly unknown[],
    rootKey: string,
    prefix: readonly number[]
  ): void => {
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      if (!isPlainRecord(node)) continue;
      const path = [...prefix, i];
      if (node.type === AUDIO_BUTTON_TYPE) {
        found.push({
          forbiddenKeys: inspectAudioButtonForbiddenKeys(node),
          label: typeof node.label === 'string' ? node.label : '',
          mode: typeof node.mode === 'string' ? node.mode : '',
          node,
          path,
          rootKey,
          ...(typeof node.targetTabId === 'string'
            ? { targetTabId: node.targetTabId }
            : {}),
        });
      }
      if (Array.isArray(node.children)) {
        walk(node.children, rootKey, path);
      }
    }
  };

  walk(normalized.children, 'main', []);
  for (const rootKey of Object.keys(normalized.roots).sort()) {
    const rootNodes = normalized.roots[rootKey];
    if (Array.isArray(rootNodes)) {
      walk(rootNodes, rootKey, []);
    }
  }

  return found;
};

/**
 * Zero-oracle allowlist scrubber for `audioButton` inline nodes during `projectRead`.
 * When a document has a `'doc-tabs'` manifest, keeps an `audioButton` ONLY if its
 * resolved target tab (`targetTabId ?? 'main'`) is in `allowedTabIds` — dropping
 * buttons targeting denied tabs and nonexistent tabs identically.
 */
export const scrubUnauthorizedAudioButtonsInNodes = (
  nodes: ReadonlyArray<Record<string, unknown>>,
  options: ScrubAudioButtonsOptions
): ScrubAudioButtonsResult => {
  let removed = 0;
  let scrubbedLabels = 0;

  const scrubLabelText = (label: string): string => {
    if (
      !options.redactTextPatterns ||
      options.redactTextPatterns.length === 0
    ) {
      return label;
    }
    let out = label;
    for (const pattern of options.redactTextPatterns) {
      const cloned = new RegExp(
        pattern.source,
        pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`
      );
      const next = out.replace(cloned, '[REDACTED]');
      if (next !== out) {
        scrubbedLabels += 1;
        out = next;
      }
    }
    return out;
  };

  const walk = (list: readonly unknown[]): Array<Record<string, unknown>> => {
    const result: Array<Record<string, unknown>> = [];
    for (const raw of list) {
      if (!isPlainRecord(raw)) continue;

      if (raw.type === AUDIO_BUTTON_TYPE) {
        const targetTabId =
          typeof raw.targetTabId === 'string' && raw.targetTabId.trim()
            ? raw.targetTabId.trim()
            : 'main';
        if (
          options.hasTabsManifest &&
          (!options.allowedTabIds || !options.allowedTabIds.has(targetTabId))
        ) {
          removed += 1;
          continue;
        }
        const nextLabel =
          typeof raw.label === 'string' ? scrubLabelText(raw.label) : '';
        const cleaned: Record<string, unknown> = {
          ...sanitizeAudioButtonProps({ ...raw, label: nextLabel }),
          ...(typeof raw.id === 'string' ? { id: raw.id } : {}),
          children: [{ text: '' }],
          type: AUDIO_BUTTON_TYPE,
        };
        result.push(cleaned);
        continue;
      }

      if (Array.isArray(raw.children)) {
        const hadAudioChild = raw.children.some(
          (c) => isPlainRecord(c) && c.type === AUDIO_BUTTON_TYPE
        );
        const nextChildren = walk(raw.children);
        if (hadAudioChild && nextChildren.length === 0) {
          nextChildren.push({ text: '' });
        }
        result.push({
          ...raw,
          children: nextChildren,
        });
      } else {
        result.push({ ...raw });
      }
    }
    return result;
  };

  const outNodes = walk(nodes);
  return {
    nodes: outNodes,
    removed,
    scrubbedLabels,
  };
};

const isFalsyCloudSafeFlag = (value: unknown): boolean =>
  value === false ||
  (typeof value === 'string' && value.trim().toLowerCase() === 'false');

const isTruthyPrivateFlag = (value: unknown): boolean =>
  value === true ||
  (typeof value === 'string' && value.trim().toLowerCase() === 'true');

/**
 * Pure document/tab metadata CloudSafe inspector (intersected with Plite's
 * `inspectFrontmatterCloudSafe` and `inspectDocumentMetaCloudSafe` in Business).
 * Fails closed on malformed metadata, `private: true`, `cloudSafe: false`,
 * or any configured denied metadata key.
 */
export const inspectDocAudioMetaCloudSafe = (
  meta: unknown,
  deniedKeys?: readonly string[]
): DocAudioMetaCloudSafeResult => {
  if (meta === undefined || meta === null) {
    return { allowed: true, malformed: false };
  }
  if (!isPlainRecord(meta)) {
    return {
      allowed: false,
      malformed: true,
      reason: 'cloudsafe-malformed-meta',
    };
  }

  if (isTruthyPrivateFlag(meta.private)) {
    return {
      allowed: false,
      malformed: false,
      reason: 'cloudsafe-private-true',
    };
  }
  if (
    isFalsyCloudSafeFlag(meta.cloudSafe) ||
    isFalsyCloudSafeFlag(meta.cloud_safe)
  ) {
    return {
      allowed: false,
      malformed: false,
      reason: 'cloudsafe-flag-false',
    };
  }

  if (deniedKeys) {
    for (const key of deniedKeys) {
      if (
        Object.hasOwn(meta, key) &&
        meta[key] !== undefined &&
        meta[key] !== false &&
        meta[key] !== null
      ) {
        return {
          allowed: false,
          malformed: false,
          reason: `cloudsafe-denied-key:${key}`,
        };
      }
    }
  }

  const mdFrontmatter = meta['markdown.frontmatter'];
  if (mdFrontmatter !== undefined && mdFrontmatter !== null) {
    if (
      !isPlainRecord(mdFrontmatter) ||
      typeof mdFrontmatter.value !== 'string'
    ) {
      return {
        allowed: false,
        malformed: true,
        reason: 'cloudsafe-malformed-frontmatter',
      };
    }
    const rawFm = mdFrontmatter.value;
    if (/^\s*private\s*[:=]\s*true\b/im.test(rawFm)) {
      return {
        allowed: false,
        malformed: false,
        reason: 'cloudsafe-private-true',
      };
    }
    if (/^\s*cloud[_-]?safe\s*[:=]\s*false\b/im.test(rawFm)) {
      return {
        allowed: false,
        malformed: false,
        reason: 'cloudsafe-flag-false',
      };
    }
    if (deniedKeys) {
      for (const key of deniedKeys) {
        const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        if (new RegExp(`^\\s*${escaped}\\s*[:=]`, 'im').test(rawFm)) {
          return {
            allowed: false,
            malformed: false,
            reason: `cloudsafe-denied-key:${key}`,
          };
        }
      }
    }
  }

  if (typeof meta.frontmatter === 'string') {
    const rawFm = meta.frontmatter;
    if (/^\s*private\s*[:=]\s*true\b/im.test(rawFm)) {
      return {
        allowed: false,
        malformed: false,
        reason: 'cloudsafe-private-true',
      };
    }
    if (/^\s*cloud[_-]?safe\s*[:=]\s*false\b/im.test(rawFm)) {
      return {
        allowed: false,
        malformed: false,
        reason: 'cloudsafe-flag-false',
      };
    }
  }

  return { allowed: true, malformed: false };
};
