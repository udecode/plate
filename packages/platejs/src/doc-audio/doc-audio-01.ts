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

export const isPlainRecord = (
  value: unknown
): value is Record<string, unknown> =>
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

export const normalizeDocumentRoots = (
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
        : Object.hasOwn(normalized.roots, target.rootKey)
          ? (normalized.roots[target.rootKey] ?? [])
          : [];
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
