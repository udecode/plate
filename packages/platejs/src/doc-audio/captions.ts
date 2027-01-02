import {
  type DocAudioCueTimingInput,
  type DocAudioVttCue,
  DOC_AUDIO_MAX_VTT_CUES,
  normalizeDocAudioText,
  type DocAudioSpeakerRole,
} from './speech';

/** Escapes cue text newlines, angle brackets, and `-->` sequences so untrusted text cannot forge WebVTT cues. */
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

/** Reverses WebVTT entity escaping produced by `escapeWebVttText`. */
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

/** Computes sequential start/end `DocAudioVttCue` records from ordered segment durations. */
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

/** Serializes `DocAudioVttCue` records into an escaped WebVTT caption file carrying block-sync metadata. */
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

/** Parses a WebVTT caption file back into bounded `DocAudioVttCue` records with block attribution. */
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

/** Finds the active `DocAudioVttCue` covering a given playback timestamp in milliseconds. */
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
