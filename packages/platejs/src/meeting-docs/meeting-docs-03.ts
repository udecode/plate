import {
  type AudioRetentionEvaluation,
  CONSENT_MODE_RANK,
  type EvaluateAudioRetentionOptions,
  type EvaluateMeetingConsentInput,
  extractMeetingCitations,
  formatTimestampMs,
  getDocumentRoots,
  type GroundedFollowUpCitation,
  type GroundedFollowUpPacks,
  type GroundedFollowUpPacksInput,
  HARD_MAX_AUDIO_RETENTION_MS,
  isLeafPendingDeletedOrUnbolded,
  isRecord,
  MEETING_CITATION_NODE_TYPE,
  type MeetingAudioLease,
  type MeetingConsentEvaluation,
  type MeetingConsentMode,
  type MeetingJsonNode,
  type MeetingSpeaker,
  normalizeMeetingText,
  type TranscriptSegment,
} from './meeting-docs-01';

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

function stripAuthoredAndConfidentialText(node: MeetingJsonNode): string {
  if (typeof node.text === 'string') {
    return isLeafPendingDeletedOrUnbolded(node) ? '' : node.text;
  }
  if (node.type === MEETING_CITATION_NODE_TYPE) {
    return typeof node.citationLabel === 'string'
      ? ` ${node.citationLabel}`
      : '';
  }
  if (Array.isArray(node.children)) {
    return node.children
      .map((child) =>
        isRecord(child) ? stripAuthoredAndConfidentialText(child) : ''
      )
      .join('');
  }
  return '';
}

/** Builds grounded Deck and EmailPress follow-up documents linked to visible transcript citations. */
export function buildGroundedFollowUpPacks(
  input: GroundedFollowUpPacksInput
): GroundedFollowUpPacks {
  const visibleSegmentById = new Map<string, TranscriptSegment>();
  for (const seg of input.segments) {
    if (!seg.confidential) {
      visibleSegmentById.set(seg.id, seg);
    }
  }
  const speakerById = new Map<string, MeetingSpeaker>();
  for (const speaker of input.speakers) {
    speakerById.set(speaker.id, speaker);
  }

  const rawCitations = extractMeetingCitations(input.document);
  const resolvedCitations: GroundedFollowUpCitation[] = [];
  const rejectedSegmentIds: string[] = [];
  const seenSegments = new Set<string>();

  for (const cite of rawCitations) {
    const seg = visibleSegmentById.get(cite.segmentId);
    if (!seg) {
      rejectedSegmentIds.push(cite.segmentId);
      continue;
    }
    if (seenSegments.has(seg.id)) {
      continue;
    }
    seenSegments.add(seg.id);
    const speakerLabel = speakerById.get(seg.speakerId)?.name ?? seg.speakerId;
    resolvedCitations.push({
      citationLabel: `${formatTimestampMs(seg.startMs)} ${speakerLabel}`,
      segmentId: seg.id,
      speakerLabel,
      startMs: seg.startMs,
    });
  }

  // Extract clean plain-text bullets from main root (stripping unprojected authored marks)
  const mainNodes = getDocumentRoots(input.document)[0]?.nodes ?? [];
  const bulletLines: string[] = [];
  for (const node of mainNodes) {
    const text = normalizeMeetingText(
      stripAuthoredAndConfidentialText(node)
    ).trim();
    if (text.length > 0) {
      bulletLines.push(text);
    }
  }

  const cleanTitle =
    normalizeMeetingText(input.meetingTitle).trim() || 'Meeting Recap';
  const summaryText =
    input.summary !== undefined
      ? normalizeMeetingText(input.summary).trim()
      : `${bulletLines.length} tracked decisions grounded in ${resolvedCitations.length} verified transcript citations.`;

  // #20 EmailPress compatible document (clean nodes, zero authored marks)
  const emailChildren: MeetingJsonNode[] = [
    {
      children: [{ text: cleanTitle }],
      level: 1,
      type: 'heading',
    },
    {
      children: [{ text: summaryText }],
      type: 'paragraph',
    },
    ...bulletLines.map((line) => ({
      children: [{ text: line }],
      type: 'paragraph',
    })),
    ...(resolvedCitations.length > 0
      ? [
          {
            children: [{ text: 'Transcript Citations' }],
            level: 2,
            type: 'heading',
          },
          ...resolvedCitations.map((cite) => {
            const seg = visibleSegmentById.get(cite.segmentId);
            return {
              children: [
                { bold: true, text: `${cite.citationLabel}: ` },
                { text: normalizeMeetingText(seg?.text ?? '').trim() },
              ],
              type: 'paragraph',
            };
          }),
        ]
      : []),
  ];

  // #9 Deck compatible document (H1/H2 heading split mode)
  const deckChildren: MeetingJsonNode[] = [
    {
      children: [{ text: cleanTitle }],
      level: 1,
      type: 'heading',
    },
    {
      children: [{ text: summaryText }],
      type: 'paragraph',
    },
    {
      children: [{ text: 'Key Decisions & Anchors' }],
      level: 2,
      type: 'heading',
    },
    ...bulletLines.slice(0, 6).map((line) => ({
      children: [{ text: line }],
      type: 'paragraph',
    })),
    ...(resolvedCitations.length > 0
      ? [
          {
            children: [{ text: 'Grounded Provenance' }],
            level: 2,
            type: 'heading',
          },
          ...resolvedCitations.map((cite) => {
            const seg = visibleSegmentById.get(cite.segmentId);
            return {
              children: [
                { bold: true, text: `${cite.citationLabel}: ` },
                { text: normalizeMeetingText(seg?.text ?? '').trim() },
              ],
              type: 'paragraph',
            };
          }),
        ]
      : []),
  ];

  return {
    citations: resolvedCitations,
    deckDocument: {
      children: deckChildren,
      meta: {
        citationCount: resolvedCitations.length,
        meetingId: input.meetingId,
        source: 'meeting-docs',
      },
    },
    emailPressDocument: {
      children: emailChildren,
      meta: {
        citationCount: resolvedCitations.length,
        meetingId: input.meetingId,
        previewText: summaryText.slice(0, 140),
        subject: `Recap: ${cleanTitle}`,
      },
    },
    rejectedSegmentIds,
  };
}
