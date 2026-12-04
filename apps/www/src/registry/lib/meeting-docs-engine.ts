/**
 * Pure, zero-import, Web-Standard (ES2023 + DOM) engine for Meeting-to-Tracked-Doc
 * workspaces. Shared byte-identically across MIT (`@plate/meeting-docs-engine`),
 * Pro (`@plate-pro/meeting-docs`), and Business (`@plate-business/security-kernel`).
 */

export type MeetingConsentMode = 'hipaa' | 'one-party' | 'two-party';

export type MeetingConsentStatus = 'granted' | 'pending' | 'revoked';

export type MeetingPiiCategory =
  | 'credit-card'
  | 'custom'
  | 'dob'
  | 'email'
  | 'iban'
  | 'mrn'
  | 'phone'
  | 'speaker-name'
  | 'ssn';

export type MeetingJsonNode = Readonly<Record<string, unknown>>;

export type MeetingRootedDocument =
  | readonly MeetingJsonNode[]
  | Readonly<{
      children: readonly MeetingJsonNode[];
      roots?: Readonly<Record<string, readonly MeetingJsonNode[]>>;
    }>;

export interface MeetingSpeaker {
  readonly email?: string;
  readonly id: string;
  readonly name: string;
  readonly role?: string;
}

export interface TranscriptSegment {
  readonly confidential?: boolean;
  readonly endMs: number;
  readonly id: string;
  readonly speakerId: string;
  readonly startMs: number;
  readonly text: string;
}

export interface MeetingAnchorSpan {
  readonly anchorId: string;
  readonly blockId: string;
  readonly inlineContext: string;
  readonly normalizedText: string;
  readonly ordinal: number;
  readonly root: string;
  readonly text: string;
}

export interface MeetingCitationNode {
  readonly children: readonly [{ readonly text: string }];
  readonly citationLabel: string;
  readonly meetingId: string;
  readonly segmentId: string;
  readonly speakerId: string;
  readonly speakerLabel: string;
  readonly startMs: number;
  readonly type: 'meetingCitation';
}

export interface MeetingProvenanceMeta {
  readonly anchorId?: string;
  readonly citationLabel: string;
  readonly meetingId: string;
  readonly segmentId: string;
  readonly source: 'meeting-enhance' | 'voice-command';
  readonly speakerId: string;
  readonly speakerLabel: string;
  readonly timestampMs: number;
}

export interface MeetingConsentAttestation {
  readonly expiresAt?: number;
  readonly grantedAt?: number;
  readonly jurisdiction?: string;
  readonly participantId: string;
  readonly revokedAt?: number;
  readonly status: MeetingConsentStatus;
}

export interface AuthoritativeMeetingConsent {
  readonly attestations: readonly MeetingConsentAttestation[];
  readonly meetingId: string;
  readonly mode?: MeetingConsentMode;
  readonly requiredParticipantIds: readonly string[];
  readonly rosterVersion: string;
  readonly spaceId?: string;
  readonly startedAtMs: number;
}

export interface EgressDestinationAttestation {
  readonly baaVerified: boolean;
  readonly endpointId: string;
  readonly region?: string;
}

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

export interface BoldAnchorVerificationResult {
  readonly afterAnchorCount: number;
  readonly beforeAnchorCount: number;
  readonly missingAnchors: readonly MeetingAnchorSpan[];
  readonly ok: boolean;
}

export interface MeetingWikilinkTarget {
  readonly id: string;
  readonly keywords: readonly string[];
  readonly label: string;
  readonly slug: string;
}

export interface PlannedBlockEnhancement {
  readonly anchorId: string;
  readonly blockId: string;
  readonly citation: MeetingCitationNode;
  readonly expandedDetail: string;
  readonly provenance: MeetingProvenanceMeta;
  readonly root: string;
  readonly segmentId: string;
  readonly speakerId: string;
  readonly speakerLabel: string;
  readonly startMs: number;
  readonly wikilink?: MeetingWikilinkTarget;
}

export interface PlanMeetingEnhancementInput {
  readonly docRevision?: string;
  readonly document: MeetingRootedDocument;
  readonly meetingId: string;
  readonly segments: readonly TranscriptSegment[];
  readonly speakers: readonly MeetingSpeaker[];
  readonly wikilinkTargets?: readonly MeetingWikilinkTarget[];
}

export interface PlannedMeetingEnhancement {
  readonly anchors: readonly MeetingAnchorSpan[];
  readonly docRevision?: string;
  readonly enhancements: readonly PlannedBlockEnhancement[];
  readonly meetingId: string;
  readonly skippedLockedBlockIds: readonly string[];
}

export interface ScrubMeetingPiiOptions {
  readonly customPatterns?: readonly RegExp[];
  readonly speakerTokens?: readonly SpeakerScrubToken[];
}

export interface SpeakerScrubToken {
  readonly replacement: string;
  readonly token: string;
}

export interface ScrubMeetingPiiResult {
  readonly counts: Readonly<Record<MeetingPiiCategory, number>>;
  readonly redactedCount: number;
  readonly text: string;
}

export interface PrepareMeetingEgressInput {
  readonly canIncludeSegment?: (segment: TranscriptSegment) => boolean;
  readonly consent?: AuthoritativeMeetingConsent;
  readonly customPatterns?: readonly RegExp[];
  readonly meetingId: string;
  readonly nowMs?: number;
  readonly prompt?: string;
  readonly segments: readonly TranscriptSegment[];
  readonly shorthand: string;
  readonly speakers: readonly MeetingSpeaker[];
  readonly title: string;
}

export interface RedactedEgressSegment {
  readonly endMs: number;
  readonly index: number;
  readonly speakerAlias: string;
  readonly startMs: number;
  readonly text: string;
}

export interface RedactedMeetingEgressDto {
  readonly meetingId: string;
  readonly prompt?: string;
  readonly segments: readonly RedactedEgressSegment[];
  readonly shorthand: string;
  readonly title: string;
}

export interface RedactedMeetingEgressAudit {
  readonly omittedSegmentCount: number;
  readonly redactedPiiCount: number;
  readonly redactedSpeakerMentionCount: number;
  readonly visibleSegmentCount: number;
}

export interface RedactedMeetingEgressPayload {
  readonly audit: RedactedMeetingEgressAudit;
  readonly canonicalEgressJson: string;
  readonly egressDto: RedactedMeetingEgressDto;
  readonly localAliasMap: Readonly<Record<string, string>>;
}

export type MeetingConsentRefusalCode =
  | 'voice-consent-expired'
  | 'voice-consent-incomplete'
  | 'voice-consent-missing'
  | 'voice-consent-revoked'
  | 'voice-consent-roster-empty'
  | 'voice-hipaa-baa-missing'
  | 'voice-unconsented-speaker';

export interface EvaluateMeetingConsentInput {
  readonly consent: AuthoritativeMeetingConsent | null | undefined;
  readonly destination?: EgressDestinationAttestation | null;
  readonly diarizedSpeakerIds?: readonly string[];
  readonly nowMs: number;
  readonly policyMode: MeetingConsentMode;
  readonly requireHipaaBaa?: boolean;
}

export interface MeetingConsentEvaluation {
  readonly code?: MeetingConsentRefusalCode;
  readonly consentedParticipantIds: readonly string[];
  readonly effectiveMode: MeetingConsentMode;
  readonly missingParticipantIds: readonly string[];
  readonly ok: boolean;
  readonly reason?: string;
  readonly revokedParticipantIds: readonly string[];
}

export type AudioRetentionRefusalCode =
  | 'audio-lease-invalid'
  | 'audio-not-purged'
  | 'audio-retention-exceeded'
  | 'audio-still-present-in-storage';

export interface EvaluateAudioRetentionOptions {
  readonly audioObjectStillPresent: boolean;
  readonly nowMs: number;
  readonly policyMaxRetentionMs?: number;
}

export interface AudioRetentionEvaluation {
  readonly code?: AudioRetentionRefusalCode;
  readonly effectiveMaxRetentionMs: number;
  readonly ok: boolean;
  readonly reason?: string;
  readonly observedRetentionMs?: number;
}

export interface GroundedFollowUpCitation {
  readonly citationLabel: string;
  readonly segmentId: string;
  readonly speakerLabel: string;
  readonly startMs: number;
}

export interface GroundedFollowUpPacksInput {
  readonly document: MeetingRootedDocument;
  readonly meetingId: string;
  readonly meetingTitle: string;
  readonly segments: readonly TranscriptSegment[];
  readonly speakers: readonly MeetingSpeaker[];
  readonly summary?: string;
}

export interface GroundedFollowUpPacks {
  readonly citations: readonly GroundedFollowUpCitation[];
  readonly deckDocument: Readonly<{
    children: readonly MeetingJsonNode[];
    meta: Readonly<Record<string, unknown>>;
  }>;
  readonly emailPressDocument: Readonly<{
    children: readonly MeetingJsonNode[];
    meta: Readonly<Record<string, unknown>>;
  }>;
  readonly rejectedSegmentIds: readonly string[];
}

export const HARD_MAX_AUDIO_RETENTION_MS = 300_000;

export const MEETING_CITATION_NODE_TYPE = 'meetingCitation' as const;

const INVISIBLE_AND_BIDI_RE =
  /[\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g;

const HONORIFIC_PREFIX_RE = /^(?:dr|mr|mrs|ms|mx|prof)\.?\s+/i;

const SPEAKER_STOPWORDS = new Set([
  'and',
  'del',
  'for',
  'from',
  'inc',
  'llc',
  'ltd',
  'the',
  'van',
  'von',
  'with',
]);

const CONSENT_MODE_RANK: Readonly<Record<MeetingConsentMode, number>> = {
  hipaa: 3,
  'one-party': 1,
  'two-party': 2,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function normalizeMeetingText(input: string): string {
  return input.normalize('NFKC').replace(INVISIBLE_AND_BIDI_RE, '');
}

function normalizeAnchorText(input: string): string {
  return normalizeMeetingText(input).replace(/\s+/g, ' ').trim();
}

export function formatTimestampMs(ms: number): string {
  const safeMs = Number.isFinite(ms) && ms > 0 ? Math.floor(ms) : 0;
  const totalSeconds = Math.floor(safeMs / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const mm = String(minutes).padStart(2, '0');
  const ss = String(seconds).padStart(2, '0');
  if (hours > 0) {
    return `[${hours}:${mm}:${ss}]`;
  }
  return `[${mm}:${ss}]`;
}

export function createMeetingCitationNode(input: {
  readonly meetingId: string;
  readonly segmentId: string;
  readonly speakerId: string;
  readonly speakerLabel: string;
  readonly startMs: number;
}): MeetingCitationNode {
  const citationLabel = `${formatTimestampMs(input.startMs)} ${input.speakerLabel}`;
  return {
    children: [{ text: '' }],
    citationLabel,
    meetingId: input.meetingId,
    segmentId: input.segmentId,
    speakerId: input.speakerId,
    speakerLabel: input.speakerLabel,
    startMs:
      Number.isFinite(input.startMs) && input.startMs > 0
        ? Math.floor(input.startMs)
        : 0,
    type: MEETING_CITATION_NODE_TYPE,
  };
}

export function buildMeetingAuthoredData(
  meta: MeetingProvenanceMeta
): Readonly<Record<string, boolean | number | string>> {
  const data: Record<string, boolean | number | string> = {
    citationLabel: meta.citationLabel.slice(0, 128),
    meetingId: meta.meetingId.slice(0, 128),
    segmentId: meta.segmentId.slice(0, 128),
    source: meta.source,
    speakerId: meta.speakerId.slice(0, 128),
    speakerLabel: meta.speakerLabel.slice(0, 128),
    timestampMs:
      Number.isFinite(meta.timestampMs) && meta.timestampMs > 0
        ? Math.floor(meta.timestampMs)
        : 0,
  };
  if (meta.anchorId) {
    data.anchorId = meta.anchorId.slice(0, 128);
  }
  return data;
}

function isDocumentNodeList(
  doc: MeetingRootedDocument
): doc is readonly MeetingJsonNode[] {
  return Array.isArray(doc);
}

function getDocumentRoots(
  doc: MeetingRootedDocument
): ReadonlyArray<
  Readonly<{ nodes: readonly MeetingJsonNode[]; root: string }>
> {
  if (isDocumentNodeList(doc)) {
    return [{ nodes: doc, root: 'main' }];
  }
  const entries: Array<{ nodes: readonly MeetingJsonNode[]; root: string }> = [
    { nodes: doc.children ?? [], root: 'main' },
  ];
  if (doc.roots && isRecord(doc.roots)) {
    const sortedKeys = Object.keys(doc.roots).sort();
    for (const key of sortedKeys) {
      const value = doc.roots[key];
      if (Array.isArray(value)) {
        entries.push({ nodes: value as readonly MeetingJsonNode[], root: key });
      }
    }
  }
  return entries;
}

function isLeafPendingDeletedOrUnbolded(node: MeetingJsonNode): boolean {
  for (const [key, value] of Object.entries(node)) {
    if (
      (key === 'authored' ||
        key === 'authoredChanges' ||
        key.startsWith('authored_')) &&
      value !== undefined
    ) {
      if (isRecord(value)) {
        const kind = value.kind ?? value.type;
        if (kind === 'delete' || kind === 'remove') {
          return true;
        }
        if (kind === 'format' || kind === 'update') {
          const next = value.next ?? value.props;
          if (isRecord(next) && next.bold === false) {
            return true;
          }
        }
      }
      if (Array.isArray(value)) {
        for (const item of value) {
          if (isRecord(item)) {
            const kind = item.kind ?? item.type;
            if (kind === 'delete' || kind === 'remove') {
              return true;
            }
            if (
              (kind === 'format' || kind === 'update') &&
              isRecord(item.next) &&
              item.next.bold === false
            ) {
              return true;
            }
          }
        }
      }
    }
  }
  return false;
}

function resolveInlineContext(
  node: MeetingJsonNode,
  parentContext: string
): string {
  const nodeType = typeof node.type === 'string' ? node.type : '';
  if (!nodeType) {
    return parentContext;
  }
  if (nodeType === 'a' || nodeType === 'link') {
    const url = typeof node.url === 'string' ? node.url : '';
    return `${parentContext}/link:${url}`;
  }
  if (nodeType === 'reference') {
    const ref =
      typeof node.ref === 'string'
        ? node.ref
        : typeof node.url === 'string'
          ? node.url
          : '';
    return `${parentContext}/reference:${ref}`;
  }
  return `${parentContext}/${nodeType}`;
}

export function extractBoldAnchors(
  doc: MeetingRootedDocument
): readonly MeetingAnchorSpan[] {
  const anchors: MeetingAnchorSpan[] = [];
  const rootEntries = getDocumentRoots(doc);

  for (const { nodes, root } of rootEntries) {
    for (let blockIndex = 0; blockIndex < nodes.length; blockIndex++) {
      const block = nodes[blockIndex];
      if (!isRecord(block)) {
        continue;
      }
      const blockId =
        typeof block.id === 'string' && block.id.length > 0
          ? block.id
          : `idx:${blockIndex}`;

      const rawSpans: Array<{ inlineContext: string; text: string }> = [];

      const flushSpan = (
        buffer: { inlineContext: string; text: string } | null
      ) => {
        if (!buffer) {
          return;
        }
        const normalized = normalizeAnchorText(buffer.text);
        if (normalized.length > 0) {
          rawSpans.push({
            inlineContext: buffer.inlineContext,
            text: buffer.text.trim(),
          });
        }
      };

      const walkInline = (
        children: readonly unknown[],
        inlineContext: string
      ) => {
        let currentBold: { inlineContext: string; text: string } | null = null;

        for (const child of children) {
          if (!isRecord(child)) {
            flushSpan(currentBold);
            currentBold = null;
            continue;
          }

          if (typeof child.text === 'string') {
            const isActiveBold =
              child.bold === true && !isLeafPendingDeletedOrUnbolded(child);
            if (isActiveBold) {
              if (currentBold && currentBold.inlineContext === inlineContext) {
                currentBold.text += child.text;
              } else {
                flushSpan(currentBold);
                currentBold = { inlineContext, text: child.text };
              }
            } else {
              flushSpan(currentBold);
              currentBold = null;
            }
            continue;
          }

          flushSpan(currentBold);
          currentBold = null;

          if (Array.isArray(child.children)) {
            const childContext = resolveInlineContext(child, inlineContext);
            walkInline(child.children, childContext);
          }
        }

        flushSpan(currentBold);
      };

      if (Array.isArray(block.children)) {
        walkInline(block.children, 'root');
      }

      for (const [ordinal, span] of rawSpans.entries()) {
        const normalizedText = normalizeAnchorText(span.text);
        anchors.push({
          anchorId: `${root}:${blockId}:${span.inlineContext}:${ordinal}`,
          blockId,
          inlineContext: span.inlineContext,
          normalizedText,
          ordinal,
          root,
          text: span.text,
        });
      }
    }
  }

  return anchors;
}

function buildAnchorMultiset(
  anchors: readonly MeetingAnchorSpan[]
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const anchor of anchors) {
    const key = `${anchor.root}\0${anchor.blockId}\0${anchor.inlineContext}\0${anchor.normalizedText}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

export function verifyBoldAnchorsPreserved(
  before: MeetingRootedDocument,
  after: MeetingRootedDocument
): BoldAnchorVerificationResult {
  const beforeAnchors = extractBoldAnchors(before);
  const afterAnchors = extractBoldAnchors(after);
  const afterCounts = buildAnchorMultiset(afterAnchors);
  const consumed = new Map<string, number>();
  const missingAnchors: MeetingAnchorSpan[] = [];

  for (const anchor of beforeAnchors) {
    const key = `${anchor.root}\0${anchor.blockId}\0${anchor.inlineContext}\0${anchor.normalizedText}`;
    const available = afterCounts.get(key) ?? 0;
    const used = consumed.get(key) ?? 0;
    if (used < available) {
      consumed.set(key, used + 1);
    } else {
      missingAnchors.push(anchor);
    }
  }

  return {
    afterAnchorCount: afterAnchors.length,
    beforeAnchorCount: beforeAnchors.length,
    missingAnchors,
    ok: missingAnchors.length === 0,
  };
}

export function extractMeetingCitations(
  doc: MeetingRootedDocument
): ReadonlyArray<
  Readonly<{
    blockId: string;
    citationLabel: string;
    meetingId: string;
    root: string;
    segmentId: string;
    speakerId: string;
    speakerLabel: string;
    startMs: number;
  }>
> {
  const results: Array<{
    blockId: string;
    citationLabel: string;
    meetingId: string;
    root: string;
    segmentId: string;
    speakerId: string;
    speakerLabel: string;
    startMs: number;
  }> = [];

  const visit = (nodes: readonly unknown[], root: string, blockId: string) => {
    for (const node of nodes) {
      if (!isRecord(node)) {
        continue;
      }
      if (node.type === MEETING_CITATION_NODE_TYPE) {
        results.push({
          blockId,
          citationLabel:
            typeof node.citationLabel === 'string' ? node.citationLabel : '',
          meetingId: typeof node.meetingId === 'string' ? node.meetingId : '',
          root,
          segmentId: typeof node.segmentId === 'string' ? node.segmentId : '',
          speakerId: typeof node.speakerId === 'string' ? node.speakerId : '',
          speakerLabel:
            typeof node.speakerLabel === 'string' ? node.speakerLabel : '',
          startMs: typeof node.startMs === 'number' ? node.startMs : 0,
        });
      }
      if (Array.isArray(node.children)) {
        visit(node.children, root, blockId);
      }
    }
  };

  for (const { nodes, root } of getDocumentRoots(doc)) {
    for (let i = 0; i < nodes.length; i++) {
      const block = nodes[i];
      if (!isRecord(block)) {
        continue;
      }
      const blockId =
        typeof block.id === 'string' && block.id.length > 0
          ? block.id
          : `idx:${i}`;
      if (Array.isArray(block.children)) {
        visit(block.children, root, blockId);
      }
    }
  }

  return results;
}

function collectAuthoredMetaMarkerKeys(
  records: Readonly<Record<string, unknown>> | undefined
): Set<string> {
  const keys = new Set<string>();
  if (!records || !isRecord(records)) {
    return keys;
  }
  const authoredMeta = records['authored-meta'];
  if (!isRecord(authoredMeta)) {
    return keys;
  }
  for (const [entryKey, entryValue] of Object.entries(authoredMeta)) {
    if (!isRecord(entryValue)) {
      continue;
    }
    const data = isRecord(entryValue.data) ? entryValue.data : entryValue;
    const { source } = data;
    if (source === 'meeting-enhance' || source === 'voice-command') {
      keys.add(entryKey);
    }
  }
  return keys;
}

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
        `(?<![\\p{L}\\p{N}_])${escapeRegExp(cleanToken)}(?:['’]s)?(?![\\p{L}\\p{N}_])`,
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
        const cleaned = part.replace(/^['’"]+|['’"]+$/g, '');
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
