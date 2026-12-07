import {
  type AuthoritativeMeetingConsent,
  collectAuthoredMetaMarkerKeys,
  createMeetingCitationNode,
  extractBoldAnchors,
  extractMeetingCitations,
  getDocumentRoots,
  HONORIFIC_PREFIX_RE,
  isDocumentNodeList,
  isRecord,
  type MeetingPiiCategory,
  type MeetingRootedDocument,
  type MeetingSpeaker,
  type MeetingWikilinkTarget,
  normalizeMeetingText,
  type PlanMeetingEnhancementInput,
  type PlannedBlockEnhancement,
  type PlannedMeetingEnhancement,
  type PrepareMeetingEgressInput,
  type RedactedEgressSegment,
  type RedactedMeetingEgressDto,
  type RedactedMeetingEgressPayload,
  type ScrubMeetingPiiOptions,
  type ScrubMeetingPiiResult,
  SPEAKER_STOPWORDS,
  type SpeakerScrubToken,
  type TranscriptSegment,
} from './meeting-docs-01';

/** Detects whether a document diff introduces new meeting citation or provenance markers. */
export function documentIntroducesMeetingMarkers(
  before: MeetingRootedDocument & {
    readonly records?: Readonly<Record<string, unknown>>;
  },
  after: MeetingRootedDocument & {
    readonly records?: Readonly<Record<string, unknown>>;
  }
): boolean {
  const beforeCitations = extractMeetingCitations(before);
  const afterCitations = extractMeetingCitations(after);

  if (afterCitations.length > beforeCitations.length) {
    return true;
  }

  const beforeCiteCounts = new Map<string, number>();
  for (const cite of beforeCitations) {
    const k = `${cite.root}\0${cite.blockId}\0${cite.meetingId}\0${cite.segmentId}\0${cite.startMs}`;
    beforeCiteCounts.set(k, (beforeCiteCounts.get(k) ?? 0) + 1);
  }
  const afterCiteCounts = new Map<string, number>();
  for (const cite of afterCitations) {
    const k = `${cite.root}\0${cite.blockId}\0${cite.meetingId}\0${cite.segmentId}\0${cite.startMs}`;
    afterCiteCounts.set(k, (afterCiteCounts.get(k) ?? 0) + 1);
  }
  for (const [k, count] of afterCiteCounts) {
    if (count > (beforeCiteCounts.get(k) ?? 0)) {
      return true;
    }
  }

  const beforeMeta = !isDocumentNodeList(before)
    ? collectAuthoredMetaMarkerKeys(before.records)
    : new Set<string>();
  const afterMeta = !isDocumentNodeList(after)
    ? collectAuthoredMetaMarkerKeys(after.records)
    : new Set<string>();
  for (const key of afterMeta) {
    if (!beforeMeta.has(key)) {
      return true;
    }
  }

  return false;
}

function tokenizeKeywords(text: string): string[] {
  return normalizeMeetingText(text)
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length >= 3 && !SPEAKER_STOPWORDS.has(token));
}

/** Plans deterministic bold-anchored block enhancements grounded in transcript segments and vault targets. */
export function planBoldAnchoredEnhancement(
  input: PlanMeetingEnhancementInput
): PlannedMeetingEnhancement {
  const anchors = extractBoldAnchors(input.document);
  const visibleSegments = input.segments.filter((seg) => !seg.confidential);
  const speakerById = new Map<string, MeetingSpeaker>();
  for (const speaker of input.speakers) {
    speakerById.set(speaker.id, speaker);
  }

  const lockedBlockKeys = new Set<string>();
  const skippedLockedBlockIds: string[] = [];

  for (const { nodes, root } of getDocumentRoots(input.document)) {
    for (let i = 0; i < nodes.length; i++) {
      const block = nodes[i];
      if (!isRecord(block)) {
        continue;
      }
      if (block.locked === true) {
        const blockId =
          typeof block.id === 'string' && block.id.length > 0
            ? block.id
            : `idx:${i}`;
        lockedBlockKeys.add(`${root}:${blockId}`);
        skippedLockedBlockIds.push(blockId);
      }
    }
  }

  const enhancements: PlannedBlockEnhancement[] = [];
  const seenBlocks = new Set<string>();

  for (const anchor of anchors) {
    const blockKey = `${anchor.root}:${anchor.blockId}`;
    if (lockedBlockKeys.has(blockKey) || seenBlocks.has(blockKey)) {
      continue;
    }
    const anchorTokens = tokenizeKeywords(anchor.normalizedText);
    if (anchorTokens.length === 0 || visibleSegments.length === 0) {
      continue;
    }

    let bestSegment: TranscriptSegment | null = null;
    let bestScore = 0;
    for (const seg of visibleSegments) {
      const segTokens = new Set(tokenizeKeywords(seg.text));
      let score = 0;
      for (const token of anchorTokens) {
        if (segTokens.has(token)) {
          score += 1;
        }
      }
      if (score > bestScore) {
        bestScore = score;
        bestSegment = seg;
      }
    }

    if (!bestSegment || bestScore === 0) {
      continue;
    }

    seenBlocks.add(blockKey);
    const speaker = speakerById.get(bestSegment.speakerId);
    const speakerLabel = speaker?.name ?? bestSegment.speakerId;
    const citation = createMeetingCitationNode({
      meetingId: input.meetingId,
      segmentId: bestSegment.id,
      speakerId: bestSegment.speakerId,
      speakerLabel,
      startMs: bestSegment.startMs,
    });

    let matchedWikilink: MeetingWikilinkTarget | undefined;
    if (input.wikilinkTargets && input.wikilinkTargets.length > 0) {
      const combined = new Set([
        ...anchorTokens,
        ...tokenizeKeywords(bestSegment.text),
      ]);
      for (const target of input.wikilinkTargets) {
        if (
          target.keywords.some((kw) =>
            combined.has(normalizeMeetingText(kw).toLowerCase())
          )
        ) {
          matchedWikilink = target;
          break;
        }
      }
    }

    const cleanSentence = normalizeMeetingText(bestSegment.text).trim();
    const expandedDetail = cleanSentence.endsWith('.')
      ? cleanSentence
      : `${cleanSentence}.`;

    enhancements.push({
      anchorId: anchor.anchorId,
      blockId: anchor.blockId,
      citation,
      expandedDetail,
      provenance: {
        anchorId: anchor.anchorId,
        citationLabel: citation.citationLabel,
        meetingId: input.meetingId,
        segmentId: bestSegment.id,
        source: 'meeting-enhance',
        speakerId: bestSegment.speakerId,
        speakerLabel,
        timestampMs: bestSegment.startMs,
      },
      root: anchor.root,
      segmentId: bestSegment.id,
      speakerId: bestSegment.speakerId,
      speakerLabel,
      startMs: bestSegment.startMs,
      ...(matchedWikilink ? { wikilink: matchedWikilink } : {}),
    });
  }

  return {
    anchors,
    ...(input.docRevision !== undefined
      ? { docRevision: input.docRevision }
      : {}),
    enhancements,
    meetingId: input.meetingId,
    skippedLockedBlockIds,
  };
}

function isValidSsnDigits(digits: string): boolean {
  if (!/^\d{9}$/.test(digits)) {
    return false;
  }
  const area = Number(digits.slice(0, 3));
  const group = Number(digits.slice(3, 5));
  const serial = Number(digits.slice(5, 9));
  if (area === 0 || area === 666 || area >= 900) {
    return false;
  }
  if (group === 0 || serial === 0) {
    return false;
  }
  return true;
}

function isValidLuhn(digits: string): boolean {
  if (!/^\d{13,19}$/.test(digits)) {
    return false;
  }
  let sum = 0;
  let alternate = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let digit = Number(digits[i]);
    if (alternate) {
      digit *= 2;
      if (digit > 9) {
        digit -= 9;
      }
    }
    sum += digit;
    alternate = !alternate;
  }
  return sum % 10 === 0;
}

function isValidIban(raw: string): boolean {
  const cleaned = raw.replace(/\s+/g, '').toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(cleaned)) {
    return false;
  }
  const rearranged = cleaned.slice(4) + cleaned.slice(0, 4);
  let remainder = 0;
  for (let i = 0; i < rearranged.length; i++) {
    const code = rearranged.charCodeAt(i);
    if (code >= 48 && code <= 57) {
      remainder = (remainder * 10 + (code - 48)) % 97;
    } else if (code >= 65 && code <= 90) {
      const value = code - 55;
      remainder = (remainder * 100 + value) % 97;
    } else {
      return false;
    }
  }
  return remainder === 1;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function replaceWithSafeRegex(
  input: string,
  pattern: RegExp,
  replacer: (match: RegExpExecArray) => string | null
): { count: number; text: string } {
  const flags = pattern.flags.includes('g')
    ? pattern.flags
    : `${pattern.flags}g`;
  const re = new RegExp(pattern.source, flags);
  let out = '';
  let lastIndex = 0;
  let count = 0;

  while (true) {
    const match = re.exec(input);
    if (!match) {
      break;
    }
    if (match[0].length === 0) {
      re.lastIndex += 1;
      if (re.lastIndex > input.length) {
        break;
      }
      continue;
    }
    const replacement = replacer(match);
    if (replacement === null) {
      continue;
    }
    out += input.slice(lastIndex, match.index) + replacement;
    lastIndex = match.index + match[0].length;
    count += 1;
  }

  out += input.slice(lastIndex);
  return { count, text: out };
}

/** Redacts emails, phones, SSNs, cards, medical IDs, and speaker identities from meeting text. */
export function scrubMeetingTextPii(
  rawText: string,
  options?: ScrubMeetingPiiOptions
): ScrubMeetingPiiResult {
  let text = normalizeMeetingText(rawText);
  const counts: Record<MeetingPiiCategory, number> = {
    'credit-card': 0,
    custom: 0,
    dob: 0,
    email: 0,
    iban: 0,
    mrn: 0,
    phone: 0,
    'speaker-name': 0,
    ssn: 0,
  };

  // 1. Emails (before speaker names so email addresses never leave partial domains)
  const emailRes = replaceWithSafeRegex(
    text,
    /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi,
    () => '[REDACTED_EMAIL]'
  );
  ({ text } = emailRes);
  counts.email += emailRes.count;

  // 2. SSNs (dashed/spaced or context-prefixed)
  const ssnRes = replaceWithSafeRegex(
    text,
    /(?:\bSSN\s*[:#-]?\s*\d{3}[-\s]?\d{2}[-\s]?\d{4}\b|\b\d{3}[-\s]\d{2}[-\s]\d{4}\b)/gi,
    (m) => {
      const digits = m[0].replace(/\D/g, '');
      return isValidSsnDigits(digits) ? '[REDACTED_SSN]' : null;
    }
  );
  ({ text } = ssnRes);
  counts.ssn += ssnRes.count;

  // 3. Credit cards (Luhn verified)
  const ccRes = replaceWithSafeRegex(text, /\b(?:\d[ -]*?){13,19}\b/g, (m) => {
    const digits = m[0].replace(/\D/g, '');
    return isValidLuhn(digits) ? '[REDACTED_CARD]' : null;
  });
  ({ text } = ccRes);
  counts['credit-card'] += ccRes.count;

  // 4. IBANs (mod-97 verified)
  const ibanRes = replaceWithSafeRegex(
    text,
    /\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]){11,30}\b/gi,
    (m) => (isValidIban(m[0]) ? '[REDACTED_IBAN]' : null)
  );
  ({ text } = ibanRes);
  counts.iban += ibanRes.count;

  // 5. HIPAA MRN / Patient ID
  const mrnRes = replaceWithSafeRegex(
    text,
    /\b(?:MRN|Medical\s+Record(?:\s+Number|\s*#)?|Patient\s+ID)\s*[:#-]?\s*[A-Z0-9-]{4,16}\b/gi,
    () => '[REDACTED_MRN]'
  );
  ({ text } = mrnRes);
  counts.mrn += mrnRes.count;

  // 6. HIPAA DOB
  const dobRes = replaceWithSafeRegex(
    text,
    /\b(?:DOB|Date\s+of\s+Birth|Born)\s*[:#-]?\s*(?:\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}[-/]\d{1,2}[-/]\d{2,4})\b/gi,
    () => '[REDACTED_DOB]'
  );
  ({ text } = dobRes);
  counts.dob += dobRes.count;

  // 7. Phone numbers (US/international)
  const phoneRes = replaceWithSafeRegex(
    text,
    /(?:\+\d{1,3}[\s.-]?)?(?:\(\d{3}\)|\b\d{3})[\s.-]\d{3}[\s.-]\d{4}\b/g,
    () => '[REDACTED_PHONE]'
  );
  ({ text } = phoneRes);
  counts.phone += phoneRes.count;

  // 8. Custom caller/policy redaction patterns
  if (options?.customPatterns) {
    for (const pattern of options.customPatterns) {
      const customRes = replaceWithSafeRegex(
        text,
        pattern,
        () => '[REDACTED_CUSTOM]'
      );
      ({ text } = customRes);
      counts.custom += customRes.count;
    }
  }

  // 9. Speaker names (longest-first with possessive support)
  if (options?.speakerTokens && options.speakerTokens.length > 0) {
    const sortedTokens = [...options.speakerTokens].sort(
      (a, b) => b.token.length - a.token.length
    );
    for (const entry of sortedTokens) {
      const cleanToken = normalizeMeetingText(entry.token).trim();
      if (cleanToken.length < 3) {
        continue;
      }
      const re = new RegExp(
        `(?<![\\p{L}\\p{N}_])${escapeRegExp(cleanToken)}(?:['']s)?(?![\\p{L}\\p{N}_])`,
        'giu'
      );
      const speakerRes = replaceWithSafeRegex(
        text,
        re,
        () => entry.replacement
      );
      ({ text } = speakerRes);
      counts['speaker-name'] += speakerRes.count;
    }
  }

  const redactedCount = Object.values(counts).reduce((sum, n) => sum + n, 0);
  return { counts, redactedCount, text };
}

function buildSpeakerScrubTokens(
  speakers: readonly MeetingSpeaker[],
  visibleAliasBySpeakerId: ReadonlyMap<string, string>
): readonly SpeakerScrubToken[] {
  const tokens: SpeakerScrubToken[] = [];
  const seen = new Set<string>();

  const addToken = (rawToken: string, replacement: string) => {
    const normalized = normalizeMeetingText(rawToken).trim();
    if (normalized.length < 3) {
      return;
    }
    const lower = normalized.toLowerCase();
    if (SPEAKER_STOPWORDS.has(lower) || seen.has(lower)) {
      return;
    }
    seen.add(lower);
    tokens.push({ replacement, token: normalized });
  };

  for (const speaker of speakers) {
    const replacement =
      visibleAliasBySpeakerId.get(speaker.id) ?? '[REDACTED_SPEAKER]';
    const normalizedName = normalizeMeetingText(speaker.name).trim();
    if (normalizedName) {
      addToken(normalizedName, replacement);
      const stripped = normalizedName.replace(HONORIFIC_PREFIX_RE, '').trim();
      if (stripped && stripped !== normalizedName) {
        addToken(stripped, replacement);
      }
      const parts = stripped.split(/[\s,]+/).filter(Boolean);
      for (const part of parts) {
        const cleaned = part.replace(/^[''"]+|[''"]+$/g, '');
        if (cleaned.length >= 3) {
          addToken(cleaned, replacement);
        }
      }
    }
    if (speaker.email) {
      const normalizedEmail = normalizeMeetingText(speaker.email).trim();
      const atIdx = normalizedEmail.indexOf('@');
      if (atIdx >= 3) {
        addToken(normalizedEmail.slice(0, atIdx), replacement);
      }
    }
  }

  return tokens;
}

function buildParticipantRevocationMap(
  consent: AuthoritativeMeetingConsent | undefined,
  nowMs: number
): ReadonlyMap<string, number> {
  const map = new Map<string, number>();
  if (!consent) {
    return map;
  }
  for (const att of consent.attestations) {
    if (att.status === 'revoked') {
      const effectiveRevokedAt = att.revokedAt ?? consent.startedAtMs;
      const existing = map.get(att.participantId);
      if (existing === undefined || effectiveRevokedAt < existing) {
        map.set(att.participantId, effectiveRevokedAt);
      }
    } else if (att.revokedAt !== undefined && att.revokedAt <= nowMs) {
      const existing = map.get(att.participantId);
      if (existing === undefined || att.revokedAt < existing) {
        map.set(att.participantId, att.revokedAt);
      }
    }
  }
  return map;
}

/** Builds a consent-gated, PII-scrubbed, speaker-aliased egress payload and audit summary for external models. */
export function prepareRedactedEgressPayload(
  input: PrepareMeetingEgressInput
): RedactedMeetingEgressPayload {
  const nowMs = input.nowMs ?? Date.now();
  const revocationMap = buildParticipantRevocationMap(input.consent, nowMs);

  // Step 1: Filter confidential, policy-denied, and post-revocation segments BEFORE alias assignment
  const visibleSegments: TranscriptSegment[] = [];
  let omittedSegmentCount = 0;

  for (const segment of input.segments) {
    if (segment.confidential === true) {
      omittedSegmentCount += 1;
      continue;
    }
    const revokedAt = revocationMap.get(segment.speakerId);
    if (
      revokedAt !== undefined &&
      input.consent &&
      input.consent.startedAtMs + segment.startMs >= revokedAt
    ) {
      omittedSegmentCount += 1;
      continue;
    }
    if (input.canIncludeSegment) {
      let allowed = false;
      try {
        allowed = Boolean(input.canIncludeSegment(segment));
      } catch {
        allowed = false;
      }
      if (!allowed) {
        omittedSegmentCount += 1;
        continue;
      }
    }
    visibleSegments.push(segment);
  }

  // Step 2: Assign deterministic positional aliases strictly from visible segments
  const visibleAliasBySpeakerId = new Map<string, string>();
  const speakerById = new Map<string, MeetingSpeaker>();
  for (const speaker of input.speakers) {
    speakerById.set(speaker.id, speaker);
  }

  const localAliasMap: Record<string, string> = {};
  let nextSpeakerNum = 1;
  for (const segment of visibleSegments) {
    if (!visibleAliasBySpeakerId.has(segment.speakerId)) {
      const alias = `[SPEAKER_${nextSpeakerNum}]`;
      nextSpeakerNum += 1;
      visibleAliasBySpeakerId.set(segment.speakerId, alias);
      localAliasMap[alias] =
        speakerById.get(segment.speakerId)?.name ?? segment.speakerId;
    }
  }

  // Step 3: Build longest-first speaker scrub tokens across ALL known speakers
  const speakerTokens = buildSpeakerScrubTokens(
    input.speakers,
    visibleAliasBySpeakerId
  );

  let redactedPiiCount = 0;
  let redactedSpeakerMentionCount = 0;

  const scrubField = (value: string): string => {
    const res = scrubMeetingTextPii(value, {
      customPatterns: input.customPatterns,
      speakerTokens,
    });
    redactedPiiCount += res.redactedCount - res.counts['speaker-name'];
    redactedSpeakerMentionCount += res.counts['speaker-name'];
    return res.text;
  };

  const scrubbedTitle = scrubField(input.title);
  const scrubbedShorthand = scrubField(input.shorthand);
  const scrubbedPrompt =
    input.prompt !== undefined ? scrubField(input.prompt) : undefined;

  const scrubbedSegments: RedactedEgressSegment[] = visibleSegments.map(
    (segment, index) => ({
      endMs: segment.endMs,
      index,
      speakerAlias:
        visibleAliasBySpeakerId.get(segment.speakerId) ?? '[SPEAKER_UNKNOWN]',
      startMs: segment.startMs,
      text: scrubField(segment.text),
    })
  );

  // Strictly allowlisted outbound DTO (zero raw speakerId, segmentId, or audit counts)
  const egressDto: RedactedMeetingEgressDto =
    scrubbedPrompt !== undefined
      ? {
          meetingId: input.meetingId,
          prompt: scrubbedPrompt,
          segments: scrubbedSegments,
          shorthand: scrubbedShorthand,
          title: scrubbedTitle,
        }
      : {
          meetingId: input.meetingId,
          segments: scrubbedSegments,
          shorthand: scrubbedShorthand,
          title: scrubbedTitle,
        };

  return {
    audit: {
      omittedSegmentCount,
      redactedPiiCount,
      redactedSpeakerMentionCount,
      visibleSegmentCount: scrubbedSegments.length,
    },
    canonicalEgressJson: JSON.stringify(egressDto),
    egressDto,
    localAliasMap,
  };
}

/** Replaces anonymous speaker aliases in model output back with real participant names locally. */
export function rehydrateSpeakerAliases(
  text: string,
  aliasMap: Readonly<Record<string, string>>
): string {
  let out = text;
  const entries = Object.entries(aliasMap).sort(
    ([a], [b]) => b.length - a.length
  );
  for (const [alias, realName] of entries) {
    out = out.split(alias).join(realName);
  }
  return out;
}
