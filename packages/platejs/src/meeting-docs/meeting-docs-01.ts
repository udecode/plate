/**
 * Pure, zero-import, Web-Standard (ES2023 + DOM) engine for Meeting-to-Tracked-Doc
 * workspaces. Shared byte-identically across MIT (`@plate/meeting-docs-engine`),
 * Pro (`@plate-pro/meeting-docs`), and Business (`@plate-business/security-kernel`).
 */

export type MeetingConsentMode = 'hipaa' | 'one-party' | 'two-party';

/** Participant recording consent status (`granted`, `pending`, or `revoked`). */
export type MeetingConsentStatus = 'granted' | 'pending' | 'revoked';

/** Sensitive-data category scrubbed from meeting transcripts before external AI egress. */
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

/** Generic read-only Plate JSON node shape accepted by meeting-docs AST helpers. */
export type MeetingJsonNode = Readonly<Record<string, unknown>>;

/** Document input accepted as either a block array or a rooted document with named child roots. */
export type MeetingRootedDocument =
  | readonly MeetingJsonNode[]
  | Readonly<{
      children: readonly MeetingJsonNode[];
      roots?: Readonly<Record<string, readonly MeetingJsonNode[]>>;
    }>;

/** Diarized meeting participant metadata (ID, name, optional email and role). */
export interface MeetingSpeaker {
  readonly email?: string;
  readonly id: string;
  readonly name: string;
  readonly role?: string;
}

/** Single timestamped, speaker-attributed transcript turn with optional confidentiality flag. */
export interface TranscriptSegment {
  readonly confidential?: boolean;
  readonly endMs: number;
  readonly id: string;
  readonly speakerId: string;
  readonly startMs: number;
  readonly text: string;
}

/** Human-authored bold shorthand anchor extracted from a meeting notes block. */
export interface MeetingAnchorSpan {
  readonly anchorId: string;
  readonly blockId: string;
  readonly inlineContext: string;
  readonly normalizedText: string;
  readonly ordinal: number;
  readonly root: string;
  readonly text: string;
}

/** Inline `meetingCitation` element linking enhanced prose back to a specific speaker and transcript timestamp. */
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

/** Bounded provenance metadata attached to AI-enhanced meeting proposals via `AuthoredPlugin`. */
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

/** Verification report checking whether every human-written bold anchor survived an enhancement diff. */
export interface BoldAnchorVerificationResult {
  readonly afterAnchorCount: number;
  readonly beforeAnchorCount: number;
  readonly missingAnchors: readonly MeetingAnchorSpan[];
  readonly ok: boolean;
}

/** Workspace page candidate eligible for grounded wikilink suggestions during meeting enhancement. */
export interface MeetingWikilinkTarget {
  readonly id: string;
  readonly keywords: readonly string[];
  readonly label: string;
  readonly slug: string;
}

/** Proposed enhancement for one bold-anchored block with inline transcript citation and matched wikilinks. */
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

/** Inputs for planning bold-anchored meeting note enhancements from a document and transcript. */
export interface PlanMeetingEnhancementInput {
  readonly docRevision?: string;
  readonly document: MeetingRootedDocument;
  readonly meetingId: string;
  readonly segments: readonly TranscriptSegment[];
  readonly speakers: readonly MeetingSpeaker[];
  readonly wikilinkTargets?: readonly MeetingWikilinkTarget[];
}

/** Complete enhancement plan listing preserved bold anchors, block proposals, and grounded citations. */
export interface PlannedMeetingEnhancement {
  readonly anchors: readonly MeetingAnchorSpan[];
  readonly docRevision?: string;
  readonly enhancements: readonly PlannedBlockEnhancement[];
  readonly meetingId: string;
  readonly skippedLockedBlockIds: readonly string[];
}

/** Explicit speaker name/email replacement pair substituted with a stable anonymous alias before egress. */
export interface SpeakerScrubToken {
  readonly replacement: string;
  readonly token: string;
}

/** Options supplying speaker scrub tokens and custom redaction regexes to `scrubMeetingTextPii`. */
export interface ScrubMeetingPiiOptions {
  readonly customPatterns?: readonly RegExp[];
  readonly speakerTokens?: readonly SpeakerScrubToken[];
}

/** PII scrubbing result containing redacted text, total redactions, and per-category counts. */
export interface ScrubMeetingPiiResult {
  readonly counts: Readonly<Record<MeetingPiiCategory, number>>;
  readonly redactedCount: number;
  readonly text: string;
}

/** Inputs for building a consent-checked, PII-scrubbed, speaker-aliased egress payload for external LLMs. */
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

/** Single PII-scrubbed, alias-attributed transcript segment safe for outbound LLM requests. */
export interface RedactedEgressSegment {
  readonly endMs: number;
  readonly index: number;
  readonly speakerAlias: string;
  readonly startMs: number;
  readonly text: string;
}

/** Sanitized outbound meeting payload containing only aliased, redacted transcript segments. */
export interface RedactedMeetingEgressDto {
  readonly meetingId: string;
  readonly prompt?: string;
  readonly segments: readonly RedactedEgressSegment[];
  readonly shorthand: string;
  readonly title: string;
}

/** Audit summary counting omitted confidential segments, redacted PII matches, and aliased speakers. */
export interface RedactedMeetingEgressAudit {
  readonly omittedSegmentCount: number;
  readonly redactedPiiCount: number;
  readonly redactedSpeakerMentionCount: number;
  readonly visibleSegmentCount: number;
}

/** Complete egress preparation bundle with sanitized DTO, canonical JSON, alias map, and audit stats. */
export interface RedactedMeetingEgressPayload {
  readonly audit: RedactedMeetingEgressAudit;
  readonly canonicalEgressJson: string;
  readonly egressDto: RedactedMeetingEgressDto;
  readonly localAliasMap: Readonly<Record<string, string>>;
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

/** Transcript citation backing a generated EmailPress or Deck follow-up item. */
export interface GroundedFollowUpCitation {
  readonly citationLabel: string;
  readonly segmentId: string;
  readonly speakerLabel: string;
  readonly startMs: number;
}

/** Inputs for generating grounded follow-up deck and newsletter drafts from enhanced meeting notes. */
export interface GroundedFollowUpPacksInput {
  readonly document: MeetingRootedDocument;
  readonly meetingId: string;
  readonly meetingTitle: string;
  readonly segments: readonly TranscriptSegment[];
  readonly speakers: readonly MeetingSpeaker[];
  readonly summary?: string;
}

/** Generated follow-up EmailPress and Deck documents alongside their grounding transcript citations. */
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

/** Absolute 5-minute ceiling (`300_000 ms`) on transient audio retention leases. */
export const HARD_MAX_AUDIO_RETENTION_MS = 300_000;

/** Canonical Plate element type (`meetingCitation`) for inline clickable transcript citations. */
export const MEETING_CITATION_NODE_TYPE = 'meetingCitation' as const;

const INVISIBLE_AND_BIDI_RE =
  /[\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g;

export const HONORIFIC_PREFIX_RE = /^(?:dr|mr|mrs|ms|mx|prof)\.?\s+/i;

export const SPEAKER_STOPWORDS = new Set([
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

export const CONSENT_MODE_RANK: Readonly<Record<MeetingConsentMode, number>> = {
  hipaa: 3,
  'one-party': 1,
  'two-party': 2,
};

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Applies NFKC normalization and strips invisible/bidi control characters from meeting text. */
export function normalizeMeetingText(input: string): string {
  return input.normalize('NFKC').replace(INVISIBLE_AND_BIDI_RE, '');
}

function normalizeAnchorText(input: string): string {
  return normalizeMeetingText(input).replace(/\s+/g, ' ').trim();
}

/** Formats a millisecond offset into a `MM:SS` or `HH:MM:SS` transcript citation timestamp. */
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

/** Builds a persisted inline `meetingCitation` element anchored to a transcript segment and timestamp. */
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

/** Converts `MeetingProvenanceMeta` into bounded primitive metadata suitable for `AuthoredPlugin` data. */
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

export function isDocumentNodeList(
  doc: MeetingRootedDocument
): doc is readonly MeetingJsonNode[] {
  return Array.isArray(doc);
}

export function getDocumentRoots(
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
      const value = Object.hasOwn(doc.roots, key) ? doc.roots[key] : undefined;
      if (Array.isArray(value)) {
        entries.push({ nodes: value as readonly MeetingJsonNode[], root: key });
      }
    }
  }
  return entries;
}

export function isLeafPendingDeletedOrUnbolded(node: MeetingJsonNode): boolean {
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

/** Extracts all human-authored bold shorthand spans from a meeting notes document. */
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

/** Verifies that an enhanced document preserves every bold anchor present in the original notes. */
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

/** Extracts all inline `meetingCitation` nodes and their block attribution from a document. */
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

export function collectAuthoredMetaMarkerKeys(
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
