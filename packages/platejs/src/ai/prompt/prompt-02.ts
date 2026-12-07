import {
  DEFAULT_SPEECH_MAX_TERMS,
  DEFAULT_SPEECH_THRESHOLD,
  normalizedLevenshtein,
  preserveWordCase,
  type PromptStashAttachment,
  soundex,
  type SpeechCorrection,
  type VoiceCleanupPromptInput,
} from './prompt-01';

const applyCorrectionCue = (transcript: string, cue: string): string => {
  const normalizedCue = cue.trim();

  if (normalizedCue.length === 0) return transcript;

  const lower = transcript.toLowerCase();
  const needle = normalizedCue.toLowerCase();
  const idx = lower.lastIndexOf(needle);

  if (idx === -1) return transcript;

  const after = transcript
    .slice(idx + needle.length)
    .replace(/^[\s,.:;!?-]+/, '');

  return after.length > 0 ? after : transcript.slice(0, idx).trimEnd();
};

/**
 * Applies spoken self-correction cue trimming, explicit misspelling aliases,
 * and Soundex + Levenshtein project/personal dictionary matching (project
 * terms take priority, capped at 100 combined terms).
 */
export function correctSpeechTranscript(
  transcript: string,
  options?: Readonly<{
    aliases?: Readonly<Record<string, string>>;
    correctionCue?: string;
    personalTerms?: readonly string[];
    projectTerms?: readonly string[];
  }>
): Readonly<{ corrections: readonly SpeechCorrection[]; text: string }> {
  let working = options?.correctionCue
    ? applyCorrectionCue(transcript, options.correctionCue)
    : transcript;

  const corrections: SpeechCorrection[] = [];

  if (options?.aliases) {
    const entries = Object.entries(options.aliases).sort(
      (a, b) => b[0].length - a[0].length
    );

    for (const [alias, replacement] of entries) {
      if (!alias.trim()) continue;
      const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const regex = new RegExp(`\\b${escaped}\\b`, 'gi');

      working = working.replace(regex, (matched) => {
        if (matched !== replacement) {
          corrections.push(
            Object.freeze({ distance: 0, from: matched, to: replacement })
          );
        }

        return replacement;
      });
    }
  }

  const combinedTerms: string[] = [];
  const seenLower = new Set<string>();

  for (const term of [
    ...(options?.projectTerms ?? []),
    ...(options?.personalTerms ?? []),
  ]) {
    const trimmed = term.trim();
    const key = trimmed.toLowerCase();

    if (!trimmed || seenLower.has(key)) continue;
    seenLower.add(key);
    combinedTerms.push(trimmed);
    if (combinedTerms.length >= DEFAULT_SPEECH_MAX_TERMS) break;
  }

  if (combinedTerms.length === 0) {
    return Object.freeze({
      corrections: Object.freeze(corrections),
      text: working,
    });
  }

  const termMeta = combinedTerms.map((term) => ({
    lower: term.toLowerCase(),
    soundex: soundex(term),
    term,
  }));

  const corrected = working.replace(
    /\b[A-Za-z][A-Za-z0-9_-]{2,}\b/g,
    (token) => {
      const tokenLower = token.toLowerCase();
      const tokenSoundex = soundex(token);

      let bestTerm: string | null = null;
      let bestScore = Number.POSITIVE_INFINITY;

      for (const candidate of termMeta) {
        if (candidate.lower === tokenLower) {
          bestTerm = candidate.term;
          bestScore = 0;
          break;
        }

        const rawDist = normalizedLevenshtein(tokenLower, candidate.lower);
        const effective =
          tokenSoundex && tokenSoundex === candidate.soundex
            ? rawDist * 0.3
            : rawDist;

        if (effective <= DEFAULT_SPEECH_THRESHOLD && effective < bestScore) {
          bestScore = effective;
          bestTerm = candidate.term;
        }
      }

      if (!bestTerm) return token;

      const finalWord = preserveWordCase(token, bestTerm);

      if (finalWord !== token) {
        corrections.push(
          Object.freeze({
            distance: Number(bestScore.toFixed(4)),
            from: token,
            to: finalWord,
          })
        );
      }

      return finalWord;
    }
  );

  return Object.freeze({
    corrections: Object.freeze(corrections),
    text: corrected,
  });
}

/** Assembles a bounded cleanup prompt with custom vocabulary hints for voice-to-text transcripts. */
export function buildVoiceCleanupPrompt(
  input: VoiceCleanupPromptInput
): string {
  const parts: string[] = [
    input.instructions ??
      'Clean up the spoken transcript for punctuation, technical spelling, and filler words without changing meaning. Return strict JSON {"transcription": "..."}.',
  ];

  if (input.correctionCue) {
    parts.push(`Spoken self-correction cue: "${input.correctionCue}".`);
  }
  if (input.composerBefore) {
    parts.push(
      `<composer_before>\n${input.composerBefore}\n</composer_before>`
    );
  }
  if (input.composerSelection) {
    parts.push(
      `<composer_selection>\n${input.composerSelection}\n</composer_selection>`
    );
  }
  if (input.composerAfter) {
    parts.push(`<composer_after>\n${input.composerAfter}\n</composer_after>`);
  }
  parts.push(`<transcript>\n${input.transcript}\n</transcript>`);

  return parts.join('\n\n');
}

const VOICE_FRAMING_ECHO =
  /<\/?(?:composer_before|composer_selection|composer_after|transcript)>/i;

/**
 * Parses strict `{ "transcription": "..." }` JSON from a voice cleanup model
 * and rejects any response that echoes composer framing tags.
 */
export function parseVoiceCleanupResponse(raw: string): string | null {
  const trimmed = raw.trim();

  if (!trimmed) return null;

  const jsonCandidate = trimmed.startsWith('```')
    ? trimmed
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```$/, '')
        .trim()
    : trimmed;

  let parsed: unknown;

  try {
    parsed = JSON.parse(jsonCandidate);
  } catch {
    return null;
  }

  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    Array.isArray(parsed) ||
    typeof (parsed as { transcription?: unknown }).transcription !== 'string'
  ) {
    return null;
  }

  const text = (parsed as { transcription: string }).transcription;

  if (VOICE_FRAMING_ECHO.test(text)) return null;

  return text;
}

/** Queued or steering follow-up prompt waiting for an active assistant run. */
export type PromptQueueItem = Readonly<{
  attachments?: readonly PromptStashAttachment[];
  clientMutationId?: string;
  createdAt: number;
  deliveryId?: string;
  id: string;
  message: string;
  pinnedSkillIds: readonly string[];
  recovered?: boolean;
  slotValues?: Readonly<Record<string, string>>;
  steerFollowUpAfterOrdinal?: number;
}>;

/** Reducer state governing active runs, queued follow-ups, and single in-flight steer messages. */
export type PromptQueueState = Readonly<{
  activeRunId: string | null;
  followUpBehavior: 'queue' | 'steer';
  inFlightSteer: PromptQueueItem | null;
  items: readonly PromptQueueItem[];
  nextOrdinal: number;
  recentMutationIds: readonly string[];
  stopReachedRun: boolean;
}>;

/** Action union driving enqueue, steer, run lifecycle, reorder, edit, and cancellation transitions. */
export type PromptQueueAction =
  | Readonly<{ behavior: 'queue' | 'steer'; type: 'set-behavior' }>
  | Readonly<{ runId: string; type: 'run-started' }>
  | Readonly<{ runId: string; type: 'stop-reached-run' }>
  | Readonly<{
      lastConsumedSteerDeliveryId?: string;
      runId: string;
      type: 'run-ended';
    }>
  | Readonly<{
      clientMutationId?: string;
      deliveryId?: string;
      item: Omit<
        PromptQueueItem,
        | 'clientMutationId'
        | 'deliveryId'
        | 'recovered'
        | 'steerFollowUpAfterOrdinal'
      >;
      mode?: 'alternate' | 'default' | 'queue' | 'steer';
      type: 'submit';
    }>
  | Readonly<{
      clientMutationId?: string;
      deliveryId: string;
      type: 'promote-next';
    }>
  | Readonly<{ deliveryId: string; runId: string; type: 'ack-steer' }>
  | Readonly<{ type: 'edit-latest' }>
  | Readonly<{ itemId: string; type: 'remove' }>;

/** Side-effect command emitted by the prompt queue reducer for host execution. */
export type PromptQueueEffect =
  | Readonly<{ item: PromptQueueItem; type: 'dispatch-foreground' }>
  | Readonly<{
      deliveryId: string;
      item: PromptQueueItem;
      runId: string;
      type: 'dispatch-steer';
    }>
  | Readonly<{ item: PromptQueueItem; type: 'load-into-composer' }>
  | Readonly<{ item: PromptQueueItem; type: 'requeued-unread-steer' }>
  | Readonly<{
      reason:
        | 'duplicate-mutation'
        | 'no-active-run'
        | 'queue-full'
        | 'slash-command'
        | 'stop-reached-run';
      type: 'rejected';
    }>;

const DEFAULT_MAX_QUEUE_ITEMS = 100;

const MAX_RECENT_MUTATION_IDS = 128;

/** Creates an empty prompt queue state with the chosen default follow-up behavior. */
export function createPromptQueueState(
  followUpBehavior: 'queue' | 'steer' = 'queue'
): PromptQueueState {
  return Object.freeze({
    activeRunId: null,
    followUpBehavior,
    inFlightSteer: null,
    items: Object.freeze([]),
    nextOrdinal: 1,
    recentMutationIds: Object.freeze([]),
    stopReachedRun: false,
  });
}

const isSlashCommandMessage = (message: string): boolean =>
  message.trimStart().startsWith('/');

const appendMutationId = (
  recent: readonly string[],
  clientMutationId: string | undefined
): readonly string[] => {
  if (!clientMutationId) return recent;

  return Object.freeze(
    [...recent, clientMutationId].slice(-MAX_RECENT_MUTATION_IDS)
  );
};

/**
 * Deterministic Queue & Steer state machine shared across MIT client rail and
 * Pro single-row CAS D1/DO Worker. Guards against duplicate retries
 * (`clientMutationId`), steering slash commands, steering after
 * `stopReachedRun`, wrong-run `run-ended` events, and silently dropped unread
 * steers (re-queueing unacknowledged steers ahead of later queued items).
 */
export function reducePromptQueue(
  state: PromptQueueState,
  action: PromptQueueAction
): Readonly<{ effect?: PromptQueueEffect; state: PromptQueueState }> {
  if (action.type === 'set-behavior') {
    return Object.freeze({
      state: Object.freeze({ ...state, followUpBehavior: action.behavior }),
    });
  }

  if (action.type === 'run-started') {
    return Object.freeze({
      state: Object.freeze({
        ...state,
        activeRunId: action.runId,
        inFlightSteer: null,
        stopReachedRun: false,
      }),
    });
  }

  if (action.type === 'stop-reached-run') {
    if (state.activeRunId !== action.runId) {
      return Object.freeze({ state });
    }

    return Object.freeze({
      state: Object.freeze({ ...state, stopReachedRun: true }),
    });
  }

  if (action.type === 'ack-steer') {
    if (
      state.activeRunId !== action.runId ||
      !state.inFlightSteer ||
      state.inFlightSteer.deliveryId !== action.deliveryId
    ) {
      return Object.freeze({ state });
    }

    return Object.freeze({
      state: Object.freeze({ ...state, inFlightSteer: null }),
    });
  }

  if (action.type === 'run-ended') {
    if (state.activeRunId !== action.runId) {
      return Object.freeze({ state });
    }

    const unacked =
      state.inFlightSteer &&
      state.inFlightSteer.deliveryId !== action.lastConsumedSteerDeliveryId
        ? state.inFlightSteer
        : null;

    if (unacked) {
      const recoveredItem: PromptQueueItem = Object.freeze({
        ...unacked,
        deliveryId: undefined,
        recovered: true,
      });
      const targetOrdinal =
        unacked.steerFollowUpAfterOrdinal ?? state.nextOrdinal;
      const before: PromptQueueItem[] = [];
      const after: PromptQueueItem[] = [];

      for (const existing of state.items) {
        const existingOrdinal =
          existing.steerFollowUpAfterOrdinal ?? Number.MAX_SAFE_INTEGER;

        if (existingOrdinal < targetOrdinal) {
          before.push(existing);
        } else {
          after.push(existing);
        }
      }

      const nextItems = Object.freeze(
        [...before, recoveredItem, ...after].slice(0, DEFAULT_MAX_QUEUE_ITEMS)
      );

      return Object.freeze({
        effect: Object.freeze({
          item: recoveredItem,
          type: 'requeued-unread-steer',
        }),
        state: Object.freeze({
          ...state,
          activeRunId: null,
          inFlightSteer: null,
          items: nextItems,
          stopReachedRun: false,
        }),
      });
    }

    if (state.items.length > 0) {
      const [nextItem, ...rest] = state.items;

      return Object.freeze({
        effect: Object.freeze({
          item: nextItem,
          type: 'dispatch-foreground',
        }),
        state: Object.freeze({
          ...state,
          activeRunId: null,
          inFlightSteer: null,
          items: Object.freeze(rest),
          stopReachedRun: false,
        }),
      });
    }

    return Object.freeze({
      state: Object.freeze({
        ...state,
        activeRunId: null,
        inFlightSteer: null,
        stopReachedRun: false,
      }),
    });
  }

  if (action.type === 'remove') {
    const nextItems = state.items.filter((item) => item.id !== action.itemId);

    return Object.freeze({
      state: Object.freeze({ ...state, items: Object.freeze(nextItems) }),
    });
  }

  if (action.type === 'edit-latest') {
    const latest = state.items.at(-1);

    if (!latest) {
      return Object.freeze({ state });
    }

    const nextItems = state.items.slice(0, -1);

    return Object.freeze({
      effect: Object.freeze({ item: latest, type: 'load-into-composer' }),
      state: Object.freeze({ ...state, items: Object.freeze(nextItems) }),
    });
  }

  if (action.type === 'promote-next') {
    if (
      action.clientMutationId &&
      state.recentMutationIds.includes(action.clientMutationId)
    ) {
      return Object.freeze({
        effect: Object.freeze({
          reason: 'duplicate-mutation',
          type: 'rejected',
        }),
        state,
      });
    }

    if (!state.activeRunId) {
      return Object.freeze({
        effect: Object.freeze({ reason: 'no-active-run', type: 'rejected' }),
        state,
      });
    }

    if (state.stopReachedRun) {
      return Object.freeze({
        effect: Object.freeze({ reason: 'stop-reached-run', type: 'rejected' }),
        state,
      });
    }

    if (state.items.length === 0) {
      return Object.freeze({ state });
    }

    const [head, ...rest] = state.items;

    if (isSlashCommandMessage(head.message)) {
      return Object.freeze({
        effect: Object.freeze({ reason: 'slash-command', type: 'rejected' }),
        state,
      });
    }

    const promoted: PromptQueueItem = Object.freeze({
      ...head,
      clientMutationId: action.clientMutationId ?? head.clientMutationId,
      deliveryId: action.deliveryId,
    });

    return Object.freeze({
      effect: Object.freeze({
        deliveryId: action.deliveryId,
        item: promoted,
        runId: state.activeRunId,
        type: 'dispatch-steer',
      }),
      state: Object.freeze({
        ...state,
        inFlightSteer: promoted,
        items: Object.freeze(rest),
        recentMutationIds: appendMutationId(
          state.recentMutationIds,
          action.clientMutationId
        ),
      }),
    });
  }

  // action.type === 'submit'
  if (
    action.clientMutationId &&
    state.recentMutationIds.includes(action.clientMutationId)
  ) {
    return Object.freeze({
      effect: Object.freeze({
        reason: 'duplicate-mutation',
        type: 'rejected',
      }),
      state,
    });
  }

  const ordinal = state.nextOrdinal;
  const recentMutationIds = appendMutationId(
    state.recentMutationIds,
    action.clientMutationId
  );

  if (!state.activeRunId) {
    const immediate: PromptQueueItem = Object.freeze({
      ...action.item,
      clientMutationId: action.clientMutationId,
      steerFollowUpAfterOrdinal: ordinal,
    });

    return Object.freeze({
      effect: Object.freeze({ item: immediate, type: 'dispatch-foreground' }),
      state: Object.freeze({
        ...state,
        nextOrdinal: ordinal + 1,
        recentMutationIds,
      }),
    });
  }

  const requestedMode = action.mode ?? 'default';
  const effectiveBehavior: 'queue' | 'steer' =
    requestedMode === 'queue' || requestedMode === 'steer'
      ? requestedMode
      : requestedMode === 'alternate'
        ? state.followUpBehavior === 'queue'
          ? 'steer'
          : 'queue'
        : state.followUpBehavior;

  if (effectiveBehavior === 'steer') {
    if (isSlashCommandMessage(action.item.message)) {
      return Object.freeze({
        effect: Object.freeze({ reason: 'slash-command', type: 'rejected' }),
        state,
      });
    }

    if (state.stopReachedRun) {
      return Object.freeze({
        effect: Object.freeze({ reason: 'stop-reached-run', type: 'rejected' }),
        state,
      });
    }

    const deliveryId =
      action.deliveryId ?? `steer-${ordinal}-${action.item.id}`;
    const steerItem: PromptQueueItem = Object.freeze({
      ...action.item,
      clientMutationId: action.clientMutationId,
      deliveryId,
      steerFollowUpAfterOrdinal: ordinal,
    });

    return Object.freeze({
      effect: Object.freeze({
        deliveryId,
        item: steerItem,
        runId: state.activeRunId,
        type: 'dispatch-steer',
      }),
      state: Object.freeze({
        ...state,
        inFlightSteer: steerItem,
        nextOrdinal: ordinal + 1,
        recentMutationIds,
      }),
    });
  }

  if (state.items.length >= DEFAULT_MAX_QUEUE_ITEMS) {
    return Object.freeze({
      effect: Object.freeze({ reason: 'queue-full', type: 'rejected' }),
      state,
    });
  }

  const queuedItem: PromptQueueItem = Object.freeze({
    ...action.item,
    clientMutationId: action.clientMutationId,
    steerFollowUpAfterOrdinal: ordinal,
  });

  return Object.freeze({
    state: Object.freeze({
      ...state,
      items: Object.freeze([...state.items, queuedItem]),
      nextOrdinal: ordinal + 1,
      recentMutationIds,
    }),
  });
}
