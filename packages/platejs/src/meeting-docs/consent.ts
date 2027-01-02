/** Selects the consent requirements for recording and sharing a meeting. */
export type MeetingConsentMode = 'hipaa' | 'one-party' | 'two-party';

/** Participant recording consent status (`granted`, `pending`, or `revoked`). */
export type MeetingConsentStatus = 'granted' | 'pending' | 'revoked';

/** Individual participant recording-consent attestation with timestamp, expiry, and jurisdiction. */
export interface MeetingConsentAttestation {
  readonly expiresAt?: number;
  readonly grantedAt?: number;
  readonly jurisdiction?: string;
  readonly participantId: string;
  readonly revokedAt?: number;
  readonly status: MeetingConsentStatus;
}

/** Authoritative meeting-level consent record listing participant attestations and consent mode. */
export interface AuthoritativeMeetingConsent {
  readonly attestations: readonly MeetingConsentAttestation[];
  readonly meetingId: string;
  readonly mode?: MeetingConsentMode;
  readonly requiredParticipantIds: readonly string[];
  readonly rosterVersion: string;
  readonly spaceId?: string;
  readonly startedAtMs: number;
}

/** Attestation verifying whether an external ASR/LLM endpoint holds a verified BAA and approved region. */
export interface EgressDestinationAttestation {
  readonly baaVerified: boolean;
  readonly endpointId: string;
  readonly region?: string;
}

/** Short-lived audio object retention lease enforcing bounded storage and mandatory purge. */
export interface MeetingAudioLease {
  readonly audioKey: string;
  readonly byteLength: number;
  readonly createdAt: number;
  readonly maxRetentionMs: number;
  readonly meetingId: string;
  readonly purgedAt?: number;
  readonly sha256?: string;
  readonly spaceId?: string;
}

/** Reason code explaining why recording or egress consent evaluation failed closed. */
export type MeetingConsentRefusalCode =
  | 'voice-consent-expired'
  | 'voice-consent-incomplete'
  | 'voice-consent-missing'
  | 'voice-consent-revoked'
  | 'voice-consent-roster-empty'
  | 'voice-hipaa-baa-missing'
  | 'voice-unconsented-speaker';

/** Inputs for evaluating participant consent and optional BAA destination requirements. */
export interface EvaluateMeetingConsentInput {
  readonly consent: AuthoritativeMeetingConsent | null | undefined;
  readonly destination?: EgressDestinationAttestation | null;
  readonly diarizedSpeakerIds?: readonly string[];
  readonly nowMs: number;
  readonly policyMode: MeetingConsentMode;
  readonly requireHipaaBaa?: boolean;
}

/** Result of fail-closed consent evaluation listing consented participants or a refusal code. */
export interface MeetingConsentEvaluation {
  readonly code?: MeetingConsentRefusalCode;
  readonly consentedParticipantIds: readonly string[];
  readonly effectiveMode: MeetingConsentMode;
  readonly missingParticipantIds: readonly string[];
  readonly ok: boolean;
  readonly reason?: string;
  readonly revokedParticipantIds: readonly string[];
}

/** Reason code explaining why a zero-retention audio lease check failed. */
export type AudioRetentionRefusalCode =
  | 'audio-lease-invalid'
  | 'audio-not-purged'
  | 'audio-retention-exceeded'
  | 'audio-still-present-in-storage';

/** Clock, object-existence, and policy-cap inputs for verifying audio lease expiry and purge. */
export interface EvaluateAudioRetentionOptions {
  readonly audioObjectStillPresent: boolean;
  readonly nowMs: number;
  readonly policyMaxRetentionMs?: number;
}

/** Result of audio retention lease verification with effective cap and any refusal code. */
export interface AudioRetentionEvaluation {
  readonly code?: AudioRetentionRefusalCode;
  readonly effectiveMaxRetentionMs: number;
  readonly ok: boolean;
  readonly reason?: string;
  readonly observedRetentionMs?: number;
}

/** Absolute 5-minute ceiling (`300_000 ms`) on transient audio retention leases. */
export const HARD_MAX_AUDIO_RETENTION_MS = 300_000;

const CONSENT_MODE_RANK: Readonly<Record<MeetingConsentMode, number>> = {
  hipaa: 3,
  'one-party': 1,
  'two-party': 2,
};

/** Evaluates one-party or two-party recording consent and BAA destination compliance fail-closed. */
export function evaluateMeetingConsent(
  input: EvaluateMeetingConsentInput
): MeetingConsentEvaluation {
  const requestedMode = input.consent?.mode;
  const effectiveMode: MeetingConsentMode =
    requestedMode &&
    CONSENT_MODE_RANK[requestedMode] > CONSENT_MODE_RANK[input.policyMode]
      ? requestedMode
      : input.policyMode;

  if (!input.consent) {
    return {
      code: 'voice-consent-missing',
      consentedParticipantIds: [],
      effectiveMode,
      missingParticipantIds: [],
      ok: false,
      reason: 'Authoritative meeting consent record is missing.',
      revokedParticipantIds: [],
    };
  }

  const required = [
    ...new Set(input.consent.requiredParticipantIds.filter(Boolean)),
  ];
  if (required.length === 0) {
    return {
      code: 'voice-consent-roster-empty',
      consentedParticipantIds: [],
      effectiveMode,
      missingParticipantIds: [],
      ok: false,
      reason: 'Authoritative participant roster cannot be empty.',
      revokedParticipantIds: [],
    };
  }

  const consented: string[] = [];
  const missing: string[] = [];
  const revoked: string[] = [];
  let hasExpired = false;

  for (const participantId of required) {
    const matching = input.consent.attestations.filter(
      (att) => att.participantId === participantId
    );
    const isRevoked = matching.some(
      (att) =>
        att.status === 'revoked' ||
        (att.revokedAt !== undefined && att.revokedAt <= input.nowMs)
    );
    if (isRevoked) {
      revoked.push(participantId);
      continue;
    }

    const activeGrant = matching.find(
      (att) =>
        att.status === 'granted' &&
        att.grantedAt !== undefined &&
        att.grantedAt <= input.nowMs &&
        (att.expiresAt === undefined || input.nowMs < att.expiresAt)
    );

    if (activeGrant) {
      consented.push(participantId);
      continue;
    }

    const expiredGrant = matching.some(
      (att) =>
        att.status === 'granted' &&
        att.expiresAt !== undefined &&
        input.nowMs >= att.expiresAt
    );
    if (expiredGrant) {
      hasExpired = true;
    }
    missing.push(participantId);
  }

  if (revoked.length > 0) {
    return {
      code: 'voice-consent-revoked',
      consentedParticipantIds: consented,
      effectiveMode,
      missingParticipantIds: missing,
      ok: false,
      reason: `Participant consent revoked for: ${revoked.join(', ')}.`,
      revokedParticipantIds: revoked,
    };
  }

  if (effectiveMode === 'one-party') {
    if (consented.length === 0) {
      return {
        code: hasExpired ? 'voice-consent-expired' : 'voice-consent-incomplete',
        consentedParticipantIds: consented,
        effectiveMode,
        missingParticipantIds: missing,
        ok: false,
        reason: hasExpired
          ? 'Meeting consent attestation has expired.'
          : 'At least one participant must grant consent.',
        revokedParticipantIds: revoked,
      };
    }
  } else {
    if (missing.length > 0) {
      return {
        code: hasExpired ? 'voice-consent-expired' : 'voice-consent-incomplete',
        consentedParticipantIds: consented,
        effectiveMode,
        missingParticipantIds: missing,
        ok: false,
        reason: hasExpired
          ? `Meeting consent expired for: ${missing.join(', ')}.`
          : `All participants must grant consent in ${effectiveMode} mode; missing: ${missing.join(', ')}.`,
        revokedParticipantIds: revoked,
      };
    }

    if (input.diarizedSpeakerIds && input.diarizedSpeakerIds.length > 0) {
      const consentedSet = new Set(consented);
      const unconsentedSpeakers = [
        ...new Set(
          input.diarizedSpeakerIds.filter((id) => !consentedSet.has(id))
        ),
      ];
      if (unconsentedSpeakers.length > 0) {
        return {
          code: 'voice-unconsented-speaker',
          consentedParticipantIds: consented,
          effectiveMode,
          missingParticipantIds: unconsentedSpeakers,
          ok: false,
          reason: `Diarized speaker(s) missing consent: ${unconsentedSpeakers.join(', ')}.`,
          revokedParticipantIds: revoked,
        };
      }
    }
  }

  if (
    (effectiveMode === 'hipaa' || Boolean(input.requireHipaaBaa)) &&
    (!input.destination || !input.destination.baaVerified)
  ) {
    return {
      code: 'voice-hipaa-baa-missing',
      consentedParticipantIds: consented,
      effectiveMode,
      missingParticipantIds: missing,
      ok: false,
      reason:
        'HIPAA mode requires a verified BAA attestation on the target ASR/LLM destination.',
      revokedParticipantIds: revoked,
    };
  }

  return {
    consentedParticipantIds: consented,
    effectiveMode,
    missingParticipantIds: missing,
    ok: true,
    revokedParticipantIds: revoked,
  };
}

/** Verifies that transient meeting audio stays within retention limits and is purged on schedule. */
export function evaluateAudioRetentionLease(
  lease: MeetingAudioLease,
  options: EvaluateAudioRetentionOptions
): AudioRetentionEvaluation {
  const policyCap = Math.min(
    Math.max(0, options.policyMaxRetentionMs ?? HARD_MAX_AUDIO_RETENTION_MS),
    HARD_MAX_AUDIO_RETENTION_MS
  );
  const effectiveMaxRetentionMs = Math.min(
    Math.max(0, lease.maxRetentionMs),
    policyCap
  );

  if (
    !lease.audioKey ||
    !Number.isFinite(lease.createdAt) ||
    lease.createdAt < 0 ||
    !Number.isFinite(lease.maxRetentionMs) ||
    lease.maxRetentionMs < 0
  ) {
    return {
      code: 'audio-lease-invalid',
      effectiveMaxRetentionMs,
      ok: false,
      reason: 'Audio retention lease metadata is invalid.',
    };
  }

  if (options.audioObjectStillPresent) {
    return {
      code: 'audio-still-present-in-storage',
      effectiveMaxRetentionMs,
      observedRetentionMs: Math.max(0, options.nowMs - lease.createdAt),
      ok: false,
      reason: `Audio object ${lease.audioKey} is still present in object storage.`,
    };
  }

  if (lease.purgedAt === undefined) {
    const elapsed = Math.max(0, options.nowMs - lease.createdAt);
    return {
      code:
        elapsed > effectiveMaxRetentionMs
          ? 'audio-retention-exceeded'
          : 'audio-not-purged',
      effectiveMaxRetentionMs,
      observedRetentionMs: elapsed,
      ok: false,
      reason:
        elapsed > effectiveMaxRetentionMs
          ? `Audio lease exceeded ${effectiveMaxRetentionMs}ms retention ceiling without purge.`
          : 'Audio lease has not been marked purged.',
    };
  }

  if (!Number.isFinite(lease.purgedAt) || lease.purgedAt < lease.createdAt) {
    return {
      code: 'audio-lease-invalid',
      effectiveMaxRetentionMs,
      ok: false,
      reason: 'Audio purge timestamp precedes lease creation.',
    };
  }

  const observedRetentionMs = lease.purgedAt - lease.createdAt;
  if (observedRetentionMs > effectiveMaxRetentionMs) {
    return {
      code: 'audio-retention-exceeded',
      effectiveMaxRetentionMs,
      observedRetentionMs,
      ok: false,
      reason: `Audio remained retained for ${observedRetentionMs}ms, exceeding ${effectiveMaxRetentionMs}ms limit.`,
    };
  }

  return {
    effectiveMaxRetentionMs,
    observedRetentionMs,
    ok: true,
  };
}
