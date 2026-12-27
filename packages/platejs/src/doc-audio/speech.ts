import { isRecord } from '../internal/engine-kit';

/** Identifies inline playback buttons in serialized documents. */
export const AUDIO_BUTTON_TYPE = 'audioButton' as const;

/** Exhaustive allowlist of persisted properties permitted on an inline `audioButton` document node. */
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

/** Supported playback generation modes (`read-aloud`, `summary`, and `overview`). */
export const DOC_AUDIO_MODES = ['read-aloud', 'summary', 'overview'] as const;

/** Union of supported document audio generation modes. */
export type DocAudioMode = (typeof DOC_AUDIO_MODES)[number];

const DOC_AUDIO_MODE_SET = new Set<string>(DOC_AUDIO_MODES);

/** Supported narrator voice persona presets for document audio synthesis. */
export const DOC_AUDIO_VOICE_STYLES = [
  'narrator',
  'educator',
  'explainer',
  'coach',
  'persuader',
  'motivator',
] as const;

/** Union of supported narrator voice style identifiers. */
export type DocAudioVoiceStyle = (typeof DOC_AUDIO_VOICE_STYLES)[number];

const DOC_AUDIO_VOICE_STYLE_SET = new Set<string>(DOC_AUDIO_VOICE_STYLES);

/** Speaker role tag (`host` or `analyst`) in a two-speaker Audio Overview script. */
export type DocAudioSpeakerRole = 'analyst' | 'host';

/** Indicates whether a TTS provider executes on-device (`local`) or sends text off-device (`cloud`). */
export type DocAudioProviderLocality = 'cloud' | 'local';

/** Maximum character length enforced on sanitized `audioButton` labels. */
export const DOC_AUDIO_MAX_LABEL_CHARS = 120;

/** Maximum character length enforced on `audioButton` target tab identifiers. */
export const DOC_AUDIO_MAX_TAB_ID_CHARS = 128;

/** Hard upper bound on extracted speech characters per synthesis request. */
export const DOC_AUDIO_MAX_TEXT_CHARS = 100_000;

/** Hard upper bound on dialogue turns planned for a two-speaker Audio Overview. */
export const DOC_AUDIO_MAX_OVERVIEW_TURNS = 24;

/** Hard upper bound on WebVTT cues emitted or parsed per audio track. */
export const DOC_AUDIO_MAX_VTT_CUES = 2000;

/** Minimum supported playback speed multiplier (`0.5x`). */
export const DOC_AUDIO_MIN_SPEED = 0.5;

/** Maximum supported playback speed multiplier (`2x`). */
export const DOC_AUDIO_MAX_SPEED = 2;

/** Default speaking rate in words per minute used for duration estimates. */
export const DOC_AUDIO_DEFAULT_WPM = 165;

const TAB_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;

export const ZERO_WIDTH_AND_BIDI_RE =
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

/** Document input accepted as either a flat block array or a rooted document with optional named tabs. */
export type DocAudioRootedDocument =
  | ReadonlyArray<Record<string, unknown>>
  | Readonly<{
      children: ReadonlyArray<Record<string, unknown>>;
      meta?: Readonly<Record<string, unknown>>;
      roots?: Readonly<Record<string, ReadonlyArray<Record<string, unknown>>>>;
    }>;

/** Extracted readable speech unit tied back to its source root key, block ID, and estimated duration. */
export interface DocSpeechBlock {
  readonly blockId: string;
  readonly blockIndex: number;
  readonly estimatedDurationMs: number;
  readonly kind: 'heading' | 'list-item' | 'paragraph' | 'quote' | 'table-row';
  readonly rootKey: string;
  readonly tabId: string | null;
  readonly text: string;
}

/** Options controlling root selection, excluded block types, and character budget during speech extraction. */
export interface ExtractDocSpeechOptions {
  readonly excludeBlockTypes?: readonly string[];
  readonly maxTextChars?: number;
  readonly rootKeys?: readonly string[];
  readonly speed?: number;
  readonly tabId?: string | null;
  readonly wpm?: number;
}

/** Single host or analyst dialogue turn in a planned two-speaker Audio Overview with source block attribution. */
export interface AudioOverviewTurn {
  readonly estimatedDurationMs: number;
  readonly rootKey: string;
  readonly sourceBlockIds: readonly string[];
  readonly speaker: DocAudioSpeakerRole;
  readonly speakerName: string;
  readonly text: string;
  readonly turnId: string;
}

/** Options configuring speaker names, turn limit, and word budget for Audio Overview script planning. */
export interface PlanAudioOverviewOptions {
  readonly analystName?: string;
  readonly hostName?: string;
  readonly maxTurns?: number;
  readonly speed?: number;
  readonly title?: string;
  readonly wpm?: number;
}

/** Timing and block-attribution input for one synthesized audio segment when building WebVTT cues. */
export interface DocAudioCueTimingInput {
  readonly blockId: string;
  readonly durationMs: number;
  readonly rootKey: string;
  readonly sourceBlockIds?: readonly string[];
  readonly speaker?: DocAudioSpeakerRole;
  readonly speakerName?: string;
  readonly text: string;
}

/** Parsed or generated WebVTT caption cue linking playback timestamps to document block IDs. */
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

/** Sanitized intent-only configuration stored on an inline `audioButton` element. */
export interface AudioButtonProps {
  readonly label: string;
  readonly mode: DocAudioMode;
  readonly speed?: number;
  readonly targetTabId?: string;
  readonly voiceStyle?: DocAudioVoiceStyle;
}

/** Persisted inline void `audioButton` AST node shape with empty text leaf child. */
export interface AudioButtonNode extends AudioButtonProps {
  readonly children: readonly [{ readonly text: '' }];
  readonly id?: string;
  readonly type: typeof AUDIO_BUTTON_TYPE;
}

/** Extracted `audioButton` node descriptor including any disallowed keys detected during auditing. */
export interface ExtractedAudioButton {
  readonly forbiddenKeys: readonly string[];
  readonly label: string;
  readonly mode: string;
  readonly node: Readonly<Record<string, unknown>>;
  readonly path: readonly number[];
  readonly rootKey: string;
  readonly targetTabId?: string;
}

/** Per-block audio segment entry inside a playback manifest with digest, path, and timing. */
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

/** Signed/hashed playback manifest describing an audio track's cache key, cues, and segments. */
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

/** Discriminated union of editor commands parsed from continuous voice dictation utterances. */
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

/** Result of scrubbing PII from speech text, reporting redacted text, match count, and matched categories. */
export interface DocAudioScrubResult {
  readonly categories: readonly string[];
  readonly redactions: number;
  readonly text: string;
}

/** Inputs hashed together to isolate cached audio artifacts by tenant, audience, content, and voice settings. */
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

/** Options controlling tab-target validation and removal rules when scrubbing `audioButton` nodes. */
export interface ScrubAudioButtonsOptions {
  readonly allowedTabIds?: ReadonlySet<string> | null;
  readonly hasTabsManifest: boolean;
  readonly redactTextPatterns?: readonly RegExp[];
}

/** Output of `audioButton` allowlist scrubbing, including sanitized nodes and counts of removed or cleaned items. */
export interface ScrubAudioButtonsResult {
  readonly nodes: Array<Record<string, unknown>>;
  readonly removed: number;
  readonly scrubbedLabels: number;
}

/** Fail-closed CloudSafe metadata inspection result indicating whether cloud TTS egress is permitted. */
export interface DocAudioMetaCloudSafeResult {
  readonly allowed: boolean;
  readonly malformed: boolean;
  readonly reason?: string;
}

/** Type guard verifying whether an unknown value is a valid `DocAudioMode`. */
export const isDocAudioMode = (value: unknown): value is DocAudioMode =>
  typeof value === 'string' && DOC_AUDIO_MODE_SET.has(value);

/** Type guard verifying whether an unknown value is a valid `DocAudioVoiceStyle`. */
export const isDocAudioVoiceStyle = (
  value: unknown
): value is DocAudioVoiceStyle =>
  typeof value === 'string' && DOC_AUDIO_VOICE_STYLE_SET.has(value);

/** Clamps an arbitrary numeric input to the valid `[DOC_AUDIO_MIN_SPEED, DOC_AUDIO_MAX_SPEED]` playback range. */
export const clampDocAudioSpeed = (value: unknown): number => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 1;
  const clamped = Math.min(
    DOC_AUDIO_MAX_SPEED,
    Math.max(DOC_AUDIO_MIN_SPEED, value)
  );
  return Math.round(clamped * 100) / 100;
};

/** Type guard validating safe, bounded target tab identifiers for `audioButton` nodes. */
export const isValidDocAudioTabId = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= DOC_AUDIO_MAX_TAB_ID_CHARS &&
  TAB_ID_RE.test(value);

/** Applies NFKC normalization, strips zero-width/bidi controls, and collapses whitespace for speech synthesis. */
export const normalizeDocAudioText = (value: string): string =>
  value
    .normalize('NFKC')
    .replaceAll(ZERO_WIDTH_AND_BIDI_RE, '')
    .replace(/\s+/g, ' ')
    .trim();

/** Returns any property keys on an `audioButton` node outside `AUDIO_BUTTON_ALLOWED_KEYS`. */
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

/** Normalizes raw `audioButton` properties into bounded, allowlisted `AudioButtonProps`. */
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

/** Builds a valid, sanitized inline void `audioButton` element ready for document insertion. */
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

const collectSpokenText = (node: unknown): string => {
  if (!isRecord(node)) return '';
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

/** Estimates spoken duration in milliseconds from normalized word count, WPM, and playback speed. */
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
    roots: isRecord(rooted.roots) ? rooted.roots : {},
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
    if (
      Object.hasOwn(normalized.roots, tabRoot) &&
      Array.isArray(normalized.roots[tabRoot])
    ) {
      return [{ rootKey: tabRoot, tabId: options.tabId }];
    }
    return [];
  }

  const ordered: Array<{
    readonly rootKey: string;
    readonly tabId: string | null;
  }> = [];
  const manifest = Object.hasOwn(normalized.roots, 'doc-tabs')
    ? normalized.roots['doc-tabs']
    : undefined;
  if (Array.isArray(manifest) && manifest.length > 0) {
    const seen = new Set<string>();
    const walkManifest = (nodes: readonly unknown[]): void => {
      for (const raw of nodes) {
        if (!isRecord(raw)) continue;
        if (raw.type === 'documentTabMain' && !seen.has('main')) {
          seen.add('main');
          ordered.push({ rootKey: 'main', tabId: 'main' });
        } else if (raw.type === 'documentTab') {
          const tabId = typeof raw.tabId === 'string' ? raw.tabId : '';
          const childRoots = isRecord(raw.childRoots) ? raw.childRoots : null;
          const contentRoot =
            childRoots && typeof childRoots.content === 'string'
              ? childRoots.content
              : tabId
                ? `tab:${tabId}`
                : '';
          if (
            tabId &&
            contentRoot &&
            Object.hasOwn(normalized.roots, contentRoot) &&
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
        if (!isRecord(row)) continue;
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
        if (isRecord(child)) {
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
        : Object.hasOwn(normalized.roots, target.rootKey)
          ? (normalized.roots[target.rootKey] ?? [])
          : [];
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      if (isRecord(node)) {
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

/** Walks a rooted document and extracts all `audioButton` elements alongside any forbidden-key findings. */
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
      if (!isRecord(node)) continue;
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
    const rootNodes = Object.hasOwn(normalized.roots, rootKey)
      ? normalized.roots[rootKey]
      : undefined;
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
      if (!isRecord(raw)) continue;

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
          (c) => isRecord(c) && c.type === AUDIO_BUTTON_TYPE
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
