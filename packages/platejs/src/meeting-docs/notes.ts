import { isRecord } from '../internal/engine-kit';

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

/** Canonical Plate element type (`meetingCitation`) for inline clickable transcript citations. */
export const MEETING_CITATION_NODE_TYPE = 'meetingCitation' as const;

const INVISIBLE_AND_BIDI_RE =
  /[\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g;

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
      const value = Object.hasOwn(doc.roots, key) ? doc.roots[key] : undefined;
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
