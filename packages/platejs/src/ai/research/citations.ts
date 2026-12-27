import { sha256HexSync } from '../../internal/edge-crypto';
import {
  canonicalizeDeepResearchJson,
  isValidResearchCitationKey,
} from './identity';
import {
  type SpotlightedWebSource,
  normalizeResearchQuoteText,
} from './web-content';

/** Minimum normalized quote length required for snippet-verified citations. */
export const DEEP_RESEARCH_MIN_QUOTE_CHARS = 20;

/** ACL-verified internal workspace document snapshot with CloudSafe flags and content digest. */
export type AuthorizedWorkspaceSource = Readonly<{
  aclAuthorized: boolean;
  authorizedAtMs: number;
  canonicalText: string;
  citationKey: string;
  cloudSafePrivate: boolean;
  confidential: boolean;
  contentSha256: string;
  docId: string;
  revision: string;
  sourceId: string;
  sourceKind: 'workspace';
  title: string;
}>;

/** Discriminated union of captured web and authorized workspace research sources. */
export type ResearchSourceRecord =
  | AuthorizedWorkspaceSource
  | SpotlightedWebSource;

/** Quote and digest evidence binding a single report claim to a captured source snapshot. */
export type ResearchCitationEvidence = Readonly<{
  citationKey: string;
  claimedQuote: string;
  docId?: string;
  endOffset?: number;
  revision?: string;
  snippetSha256: string;
  sourceContentSha256: string;
  sourceId: string;
  sourceKind: 'web' | 'workspace';
  startOffset?: number;
  url?: string;
}>;

/** Factual statement inside a research report linked to one or more citation evidences. */
export type ResearchClaim = Readonly<{
  citationKeys: readonly string[];
  claimId: string;
  evidences: readonly ResearchCitationEvidence[];
  text: string;
}>;

/** Ordered heading and claim grouping within a research report draft. */
export type ResearchReportSection = Readonly<{
  claimIds: readonly string[];
  heading: string;
}>;

/** Structured research brief containing claims, optional sections, summary, and title. */
export type ResearchReportDraft = Readonly<{
  claims: readonly ResearchClaim[];
  runId: string;
  sections?: readonly ResearchReportSection[];
  summary: string;
  title: string;
}>;

/** Specific verification failure identifying an ungrounded quote, digest mismatch, or missing source. */
export type ResearchCitationIssue = Readonly<{
  citationKey?: string;
  claimId?: string;
  code:
    | 'citation-evidence-missing'
    | 'citation-key-invalid'
    | 'citation-source-missing'
    | 'citation-source-unverified'
    | 'claim-number-mismatch'
    | 'cloudsafe-source-blocked'
    | 'empty-report'
    | 'quote-not-found'
    | 'quote-too-short'
    | 'snippet-digest-mismatch'
    | 'source-digest-mismatch'
    | 'source-identity-mismatch'
    | 'uncited-claim'
    | 'workspace-acl-denied';
  message: string;
}>;

/** Cryptographically verified citation mapping a claim to exact character offsets inside a source. */
export type VerifiedCitationRecord = Readonly<{
  citationKey: string;
  claimId: string;
  docId?: string;
  endOffset: number;
  quote: string;
  revision?: string;
  snippetSha256: string;
  sourceContentSha256: string;
  sourceId: string;
  sourceKind: 'web' | 'workspace';
  startOffset: number;
  title: string;
  url?: string;
}>;

/** Aggregate report citation verification verdict, verified records, and report digest. */
export type ResearchCitationVerificationResult = Readonly<{
  issues: readonly ResearchCitationIssue[];
  ok: boolean;
  reportDigestSha256: string;
  verifiedCitationKeys: readonly string[];
  verifiedCitations: readonly VerifiedCitationRecord[];
  verifiedCount: number;
  verifiedUrls: readonly string[];
}>;

/** Extracts currency, percentage, and numeric figures used to detect unsupported numeric claims. */
export function extractNumericTokens(text: string): readonly string[] {
  const matches =
    text.match(
      /(?<![A-Za-z0-9_])(?:[$€£¥])?\d+(?:[.,]\d+)?(?:%|[KMBT](?![A-Za-z0-9_]))?(?![A-Za-z0-9_])/g
    ) ?? [];
  const unique = new Set<string>();
  for (const m of matches) {
    unique.add(m);
  }
  return [...unique];
}

/** Computes the canonical SHA-256 digest of a research report draft. */
export function computeResearchReportDigestSha256(
  report: ResearchReportDraft
): string {
  return sha256HexSync(
    canonicalizeDeepResearchJson({
      claims: report.claims.map((c) => ({
        citationKeys: [...c.citationKeys].sort(),
        claimId: c.claimId,
        text: normalizeResearchQuoteText(c.text),
      })),
      summary: normalizeResearchQuoteText(report.summary),
      title: normalizeResearchQuoteText(report.title),
    })
  );
}

/** Verifies every claim quote, numeric figure, and source digest against captured snapshots. */
export function verifyResearchReportCitations(
  report: ResearchReportDraft,
  sources: readonly ResearchSourceRecord[]
): ResearchCitationVerificationResult {
  const issues: ResearchCitationIssue[] = [];
  const verifiedCitations: VerifiedCitationRecord[] = [];
  const verifiedKeySet = new Set<string>();
  const verifiedUrlSet = new Set<string>();

  const reportDigestSha256 = computeResearchReportDigestSha256(report);

  if (report.claims.length === 0) {
    issues.push({
      code: 'empty-report',
      message: 'Research report must contain at least one cited claim.',
    });
    return {
      issues,
      ok: false,
      reportDigestSha256,
      verifiedCitationKeys: [],
      verifiedCitations: [],
      verifiedCount: 0,
      verifiedUrls: [],
    };
  }

  const byKey = new Map<string, ResearchSourceRecord>();
  const byId = new Map<string, ResearchSourceRecord>();
  for (const source of sources) {
    byKey.set(source.citationKey, source);
    byId.set(source.sourceId, source);
  }

  for (const claim of report.claims) {
    if (claim.citationKeys.length === 0 || claim.evidences.length === 0) {
      issues.push({
        claimId: claim.claimId,
        code: 'uncited-claim',
        message: `Claim "${claim.claimId}" has no citation evidence.`,
      });
      continue;
    }

    const evidenceByKey = new Map<string, ResearchCitationEvidence>();
    for (const ev of claim.evidences) {
      evidenceByKey.set(ev.citationKey, ev);
    }

    const claimNumbers = extractNumericTokens(claim.text);
    const verifiedQuotesForClaim: string[] = [];

    for (const citationKey of claim.citationKeys) {
      if (!isValidResearchCitationKey(citationKey)) {
        issues.push({
          citationKey,
          claimId: claim.claimId,
          code: 'citation-key-invalid',
          message: `Citation key "${citationKey}" violates 80-char key format.`,
        });
        continue;
      }

      const ev = evidenceByKey.get(citationKey);
      if (!ev) {
        issues.push({
          citationKey,
          claimId: claim.claimId,
          code: 'citation-evidence-missing',
          message: `Claim "${claim.claimId}" cites "${citationKey}" without snippet evidence.`,
        });
        continue;
      }

      const source = byKey.get(citationKey) ?? byId.get(ev.sourceId);
      if (
        !source ||
        source.sourceId !== ev.sourceId ||
        source.citationKey !== citationKey
      ) {
        issues.push({
          citationKey,
          claimId: claim.claimId,
          code: 'citation-source-missing',
          message: `Citation "${citationKey}" references an unrecorded source.`,
        });
        continue;
      }

      if (source.sourceKind !== ev.sourceKind) {
        issues.push({
          citationKey,
          claimId: claim.claimId,
          code: 'source-identity-mismatch',
          message: `Citation "${citationKey}" sourceKind does not match recorded source.`,
        });
        continue;
      }

      if (source.sourceKind === 'web') {
        if (!source.egressVerified) {
          issues.push({
            citationKey,
            claimId: claim.claimId,
            code: 'citation-source-unverified',
            message: `Web source "${citationKey}" did not pass egress verification.`,
          });
          continue;
        }
        if (!ev.url || ev.url !== source.finalUrl) {
          issues.push({
            citationKey,
            claimId: claim.claimId,
            code: 'source-identity-mismatch',
            message: `Web citation "${citationKey}" URL does not match recorded finalUrl.`,
          });
          continue;
        }
      } else {
        if (source.cloudSafePrivate) {
          issues.push({
            citationKey,
            claimId: claim.claimId,
            code: 'cloudsafe-source-blocked',
            message: `Workspace source "${citationKey}" is marked CloudSafe private.`,
          });
          continue;
        }
        if (!source.aclAuthorized) {
          issues.push({
            citationKey,
            claimId: claim.claimId,
            code: 'workspace-acl-denied',
            message: `Workspace source "${citationKey}" lacks server ACL authorization.`,
          });
          continue;
        }
        if (
          !ev.docId ||
          ev.docId !== source.docId ||
          (ev.revision && ev.revision !== source.revision)
        ) {
          issues.push({
            citationKey,
            claimId: claim.claimId,
            code: 'source-identity-mismatch',
            message: `Workspace citation "${citationKey}" docId or revision mismatch.`,
          });
          continue;
        }
      }

      const normalizedSource = normalizeResearchQuoteText(source.canonicalText);
      const computedSourceDigest = sha256HexSync(normalizedSource);
      if (
        source.contentSha256 !== computedSourceDigest ||
        ev.sourceContentSha256 !== source.contentSha256
      ) {
        issues.push({
          citationKey,
          claimId: claim.claimId,
          code: 'source-digest-mismatch',
          message: `Citation "${citationKey}" snapshot digest does not match recorded source text.`,
        });
        continue;
      }

      const normalizedQuote = normalizeResearchQuoteText(ev.claimedQuote);
      const nonWhitespaceCount = normalizedQuote.replace(/\s+/g, '').length;
      if (nonWhitespaceCount < DEEP_RESEARCH_MIN_QUOTE_CHARS) {
        issues.push({
          citationKey,
          claimId: claim.claimId,
          code: 'quote-too-short',
          message: `Citation "${citationKey}" quote must have at least ${DEEP_RESEARCH_MIN_QUOTE_CHARS} non-whitespace characters.`,
        });
        continue;
      }

      const expectedSnippetDigest = sha256HexSync(normalizedQuote);
      if (ev.snippetSha256 !== expectedSnippetDigest) {
        issues.push({
          citationKey,
          claimId: claim.claimId,
          code: 'snippet-digest-mismatch',
          message: `Citation "${citationKey}" snippet digest mismatch.`,
        });
        continue;
      }

      const startOffset = normalizedSource.indexOf(normalizedQuote);
      if (startOffset === -1) {
        issues.push({
          citationKey,
          claimId: claim.claimId,
          code: 'quote-not-found',
          message: `Citation "${citationKey}" quoted snippet was not found verbatim in captured source snapshot.`,
        });
        continue;
      }
      const endOffset = startOffset + normalizedQuote.length;

      verifiedQuotesForClaim.push(normalizedQuote);
      verifiedKeySet.add(citationKey);
      if (source.sourceKind === 'web') {
        verifiedUrlSet.add(source.finalUrl);
      }
      verifiedCitations.push({
        citationKey,
        claimId: claim.claimId,
        docId: source.sourceKind === 'workspace' ? source.docId : undefined,
        endOffset,
        quote: normalizedQuote,
        revision:
          source.sourceKind === 'workspace' ? source.revision : undefined,
        snippetSha256: expectedSnippetDigest,
        sourceContentSha256: source.contentSha256,
        sourceId: source.sourceId,
        sourceKind: source.sourceKind,
        startOffset,
        title: source.title,
        url: source.sourceKind === 'web' ? source.finalUrl : undefined,
      });
    }

    // Check numeric fidelity: any concrete numeric figure in the claim must appear in at least one verified quote for that claim
    if (claimNumbers.length > 0 && verifiedQuotesForClaim.length > 0) {
      const combinedQuotes = verifiedQuotesForClaim.join(' ');
      for (const num of claimNumbers) {
        if (!combinedQuotes.includes(num)) {
          issues.push({
            claimId: claim.claimId,
            code: 'claim-number-mismatch',
            message: `Claim "${claim.claimId}" states figure "${num}" not present in its verified source quotes.`,
          });
        }
      }
    }
  }

  return {
    issues,
    ok: issues.length === 0,
    reportDigestSha256,
    verifiedCitationKeys: [...verifiedKeySet].sort(),
    verifiedCitations,
    verifiedCount: verifiedCitations.length,
    verifiedUrls: [...verifiedUrlSet].sort(),
  };
}
