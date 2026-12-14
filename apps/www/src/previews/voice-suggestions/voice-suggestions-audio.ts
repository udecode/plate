import type { VoiceTranscriptWord } from '@/registry/lib/spoken-feedback';

const DEFAULT_WAVEFORM_BARS = 32;

/** Format milliseconds as `m:ss` for recorder and playback timers. */
export const formatVoiceDuration = (ms: number): string => {
  const safeSeconds = Math.max(0, Math.round(ms / 1000));
  const minutes = Math.floor(safeSeconds / 60);
  const seconds = safeSeconds % 60;

  return `${minutes}:${String(seconds).padStart(2, '0')}`;
};

/** Find the currently active word index for a playback timestamp in ms. */
export const activeWordIndexAt = (
  words: readonly VoiceTranscriptWord[],
  timeMs: number
): number => {
  if (words.length === 0 || timeMs < 0) return -1;

  for (const word of words) {
    if (timeMs >= word.startMs && timeMs <= word.endMs) {
      return word.index;
    }
  }

  const last = words.at(-1);

  if (last && timeMs > last.endMs) return last.index;

  return 0;
};

/**
 * Generate a deterministic speech-like waveform envelope from a transcript so
 * simulated takes and restored voice cards render organic audio bars.
 */
export const generateSpeechWaveform = (
  transcript: string,
  barCount = DEFAULT_WAVEFORM_BARS
): readonly number[] => {
  let seed = 2_166_136_261;

  for (let index = 0; index < transcript.length; index += 1) {
    seed ^= transcript.charCodeAt(index);
    seed = Math.imul(seed, 16_777_619);
  }

  const nextRand = () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;

    return ((seed >>> 0) % 1000) / 1000;
  };

  const bars: number[] = [];

  for (let index = 0; index < barCount; index += 1) {
    const progress = index / Math.max(1, barCount - 1);
    const phraseEnvelope = Math.sin(progress * Math.PI);
    const cadenceDip =
      index > 4 && index < barCount - 4 && index % 9 === 0 ? 0.32 : 1;
    const raw =
      (0.22 + 0.72 * nextRand()) * (0.45 + 0.55 * phraseEnvelope) * cadenceDip;

    bars.push(Number(Math.min(1, Math.max(0.14, raw)).toFixed(2)));
  }

  return bars;
};

/**
 * Normalize raw live RMS samples recorded during capture into a fixed-length
 * bar array suitable for the playback scrubber.
 */
export const resampleWaveform = (
  samples: readonly number[],
  barCount = DEFAULT_WAVEFORM_BARS
): readonly number[] => {
  if (samples.length === 0) {
    return Array.from({ length: barCount }, () => 0.25);
  }

  const bars: number[] = [];

  for (let index = 0; index < barCount; index += 1) {
    const start = Math.floor((index * samples.length) / barCount);
    const end = Math.max(
      start + 1,
      Math.floor(((index + 1) * samples.length) / barCount)
    );
    let peak = 0;

    for (
      let cursor = start;
      cursor < end && cursor < samples.length;
      cursor += 1
    ) {
      peak = Math.max(peak, samples[cursor]);
    }

    bars.push(Number(Math.min(1, Math.max(0.14, peak)).toFixed(2)));
  }

  return bars;
};

/**
 * Create a tiny valid PCM WAV data Blob matching the waveform envelope so demo
 * voice takes have real playable audio duration with gentle speech-cadence pulses.
 */
export const createSynthesizedVoiceBlob = (
  durationMs: number,
  waveform: readonly number[]
): Blob => {
  const sampleRate = 8000;
  const clampedMs = Math.min(15_000, Math.max(800, Math.round(durationMs)));
  const numSamples = Math.floor((sampleRate * clampedMs) / 1000);
  const buffer = new ArrayBuffer(44 + numSamples * 2);
  const view = new DataView(buffer);

  const writeAscii = (offset: number, text: string) => {
    for (let index = 0; index < text.length; index += 1) {
      view.setUint8(offset + index, text.charCodeAt(index));
    }
  };

  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + numSamples * 2, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(36, 'data');
  view.setUint32(40, numSamples * 2, true);

  // Soft acoustic shimmer matching the waveform envelope so audio playback
  // advances smoothly without jarring tones.
  const bars = waveform.length > 0 ? waveform : [0.3];

  for (let sample = 0; sample < numSamples; sample += 1) {
    const progress = sample / Math.max(1, numSamples - 1);
    const barIndex = Math.min(
      bars.length - 1,
      Math.floor(progress * bars.length)
    );
    const envelope = bars[barIndex] * Math.sin(progress * Math.PI);
    const seconds = sample / sampleRate;
    const harmonic =
      0.65 * Math.sin(2 * Math.PI * 196 * seconds) +
      0.35 * Math.sin(2 * Math.PI * 294 * seconds);
    const amplitude = Math.round(harmonic * envelope * 420);

    view.setInt16(44 + sample * 2, amplitude, true);
  }

  return new Blob([buffer], { type: 'audio/wav' });
};
