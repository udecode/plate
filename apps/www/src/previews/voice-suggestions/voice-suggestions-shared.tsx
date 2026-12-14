'use client';

import type {
  VoiceCrossDocTake,
  VoiceTarget,
} from './voice-suggestions-engine';

export type RecorderPhase =
  | Readonly<{ kind: 'idle' }>
  | Readonly<{
      /** Set while a take addresses several vault docs; `hold` waits for Space release. */
      crossDoc?: 'hold' | 'tap';
      elapsedMs: number;
      kind: 'recording';
      levels: readonly number[];
      mode: 'live' | 'simulated';
      notice: string | null;
      target: VoiceTarget;
      transcript: string;
    }>
  | Readonly<{
      kind: 'processing';
      target: VoiceTarget;
      transcript: string;
    }>;

/** Cross-doc voice take wiring supplied by a multi-document host. */
export type VoiceCrossDocOptions = Readonly<{
  onStage: (transcript: string) => boolean;
  scope: string;
  take: VoiceCrossDocTake;
}>;

export const targetKeyOf = (target: VoiceTarget) =>
  target.kind === 'block'
    ? `block:${target.blockId}`
    : `frame:${target.boardId}:${target.frameId}`;

export const sameTarget = (
  left: VoiceTarget | null,
  right: VoiceTarget | null
) =>
  left !== null && right !== null && targetKeyOf(left) === targetKeyOf(right);

export function VoiceMicIcon({ className }: { className?: string }) {
  return (
    <svg
      aria-hidden
      className={className}
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth={2}
      viewBox="0 0 24 24"
    >
      <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
      <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
      <line x1={12} x2={12} y1={19} y2={22} />
    </svg>
  );
}
