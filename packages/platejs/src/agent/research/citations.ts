import { sha256HexSync } from '../../internal/edge-crypto';
import { strictJson } from '../canonical-json';
import { defined } from '../shared';
import { isCitationKey } from './identity';
import { normalizeResearchQuoteText } from './web-content';

const MIN_QUOTE_CHARS = 20;

type SourceBase = Readonly<{
  canonicalText: string;
  citationKey: string;
  contentSha256: string;
  sourceId: string;
  title: string;
}>;

/** A page or a workspace document as it was when the run read it. */
export type ResearchSourceRecord = SourceBase &
  (
    | Readonly<{
        byteLength: number;
        domain: string;
        egressVerified: boolean;
        extractorVersion: string;
        fetchedAtMs: number;
        finalUrl: string;
        requestedUrl: string;
        sourceKind: 'web';
        strippedHiddenBlocks: number;
        taint: 'untrusted-web';
      }>
    | Readonly<{
        aclAuthorized: boolean;
        authorizedAtMs: number;
        cloudSafePrivate: boolean;
        confidential: boolean;
        docId: string;
        revision: string;
        sourceKind: 'workspace';
      }>
  );

/** The quote that backs a claim, bound to the source as the run read it. */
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

/** One statement of a report with the quotes that back it. */
export type ResearchClaim = Readonly<{
  citationKeys: readonly string[];
  claimId: string;
  evidences: readonly ResearchCitationEvidence[];
  text: string;
}>;

/** A report before its citations are checked. */
export type ResearchReportDraft = Readonly<{
  claims: readonly ResearchClaim[];
  runId: string;
  sections?: ReadonlyArray<
    Readonly<{ claimIds: readonly string[]; heading: string }>
  >;
  summary: string;
  title: string;
}>;

type CitationIssue = Readonly<{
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

/** A citation whose quote is at these offsets in its source. */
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

/** What a check of the citations of a report found. */
export type ResearchCitationVerificationResult = Readonly<{
  issues: readonly CitationIssue[];
  ok: boolean;
  reportDigestSha256: string;
  verifiedCitationKeys: readonly string[];
  verifiedCitations: readonly VerifiedCitationRecord[];
  verifiedCount: number;
  verifiedUrls: readonly string[];
}>;

/** The amounts, shares and counts that a text states. */
const readFigures = (text: string): string[] => [
  ...new Set(
    text.match(
      /(?<![A-Za-z0-9_])(?:[$€£¥])?\d+(?:[.,]\d+)?(?:%|[KMBT](?![A-Za-z0-9_]))?(?![A-Za-z0-9_])/g
    )
  ),
];

/** The digest of what a report says and cites. */
export function computeResearchReportDigestSha256({
  claims,
  summary,
  title,
}: ResearchReportDraft): string {
  return sha256HexSync(
    strictJson({
      claims: claims.map(({ citationKeys, claimId, text }) => ({
        citationKeys: [...citationKeys].sort(),
        claimId,
        text: normalizeResearchQuoteText(text),
      })),
      summary: normalizeResearchQuoteText(summary),
      title: normalizeResearchQuoteText(title),
    })
  );
}

type Fault = readonly [CitationIssue['code'], string];

/** Why a source may not back a claim. */
function findSourceFault(
  source: ResearchSourceRecord,
  evidence: ResearchCitationEvidence
): Fault | null {
  const key = source.citationKey;

  if (source.sourceKind !== evidence.sourceKind) {
    return [
      'source-identity-mismatch',
      `Citation "${key}" sourceKind does not match recorded source.`,
    ];
  }
  if (source.sourceKind === 'web') {
    if (!source.egressVerified) {
      return [
        'citation-source-unverified',
        `Web source "${key}" did not pass egress verification.`,
      ];
    }

    return evidence.url && evidence.url === source.finalUrl
      ? null
      : [
          'source-identity-mismatch',
          `Web citation "${key}" URL does not match recorded finalUrl.`,
        ];
  }
  if (source.cloudSafePrivate) {
    return [
      'cloudsafe-source-blocked',
      `Workspace source "${key}" is marked CloudSafe private.`,
    ];
  }
  if (!source.aclAuthorized) {
    return [
      'workspace-acl-denied',
      `Workspace source "${key}" lacks server ACL authorization.`,
    ];
  }

  return evidence.docId &&
    evidence.docId === source.docId &&
    (!evidence.revision || evidence.revision === source.revision)
    ? null
    : [
        'source-identity-mismatch',
        `Workspace citation "${key}" docId or revision mismatch.`,
      ];
}

/** Finds a quote in its source, or says why it does not count. */
function locateQuote(
  source: ResearchSourceRecord,
  evidence: ResearchCitationEvidence
): Fault | Readonly<{ quote: string; startOffset: number }> {
  const key = source.citationKey;
  const text = normalizeResearchQuoteText(source.canonicalText);
  const quote = normalizeResearchQuoteText(evidence.claimedQuote);
  const startOffset = text.indexOf(quote);

  if (
    source.contentSha256 !== sha256HexSync(text) ||
    evidence.sourceContentSha256 !== source.contentSha256
  ) {
    return [
      'source-digest-mismatch',
      `Citation "${key}" snapshot digest does not match recorded source text.`,
    ];
  }
  if (quote.replace(/\s+/g, '').length < MIN_QUOTE_CHARS) {
    return [
      'quote-too-short',
      `Citation "${key}" quote must have at least ${MIN_QUOTE_CHARS} non-whitespace characters.`,
    ];
  }
  if (evidence.snippetSha256 !== sha256HexSync(quote)) {
    return [
      'snippet-digest-mismatch',
      `Citation "${key}" snippet digest mismatch.`,
    ];
  }

  return startOffset === -1
    ? [
        'quote-not-found',
        `Citation "${key}" quoted snippet was not found verbatim in captured source snapshot.`,
      ]
    : { quote, startOffset };
}

/** Checks that every claim has a quote that its source holds, and that the quotes hold every figure of the claim. */
export function verifyResearchReportCitations(
  report: ResearchReportDraft,
  sources: readonly ResearchSourceRecord[]
): ResearchCitationVerificationResult {
  const issues: CitationIssue[] = [];
  const verified: VerifiedCitationRecord[] = [];
  const byKey = new Map(sources.map((source) => [source.citationKey, source]));

  if (!report.claims.length) {
    issues.push({
      code: 'empty-report',
      message: 'Research report must contain at least one cited claim.',
    });
  }
  for (const { citationKeys, claimId, evidences, text } of report.claims) {
    if (!citationKeys.length || !evidences.length) {
      issues.push({
        claimId,
        code: 'uncited-claim',
        message: `Claim "${claimId}" has no citation evidence.`,
      });
      continue;
    }
    const quotes: string[] = [];

    for (const citationKey of citationKeys) {
      const fail = ([code, message]: Fault) =>
        issues.push({ citationKey, claimId, code, message });
      const evidence = evidences.findLast(
        (item) => item.citationKey === citationKey
      );
      const source = byKey.get(citationKey);

      if (!isCitationKey(citationKey)) {
        fail([
          'citation-key-invalid',
          `Citation key "${citationKey}" violates 80-char key format.`,
        ]);
        continue;
      }
      if (!evidence) {
        fail([
          'citation-evidence-missing',
          `Claim "${claimId}" cites "${citationKey}" without snippet evidence.`,
        ]);
        continue;
      }
      if (source?.sourceId !== evidence.sourceId) {
        fail([
          'citation-source-missing',
          `Citation "${citationKey}" references an unrecorded source.`,
        ]);
        continue;
      }
      const found =
        findSourceFault(source, evidence) ?? locateQuote(source, evidence);

      if (!('quote' in found)) {
        fail(found);
        continue;
      }
      const { quote, startOffset } = found;

      quotes.push(quote);
      verified.push(
        defined({
          citationKey,
          claimId,
          docId: source.sourceKind === 'workspace' ? source.docId : undefined,
          endOffset: startOffset + quote.length,
          quote,
          revision:
            source.sourceKind === 'workspace' ? source.revision : undefined,
          snippetSha256: evidence.snippetSha256,
          sourceContentSha256: source.contentSha256,
          sourceId: source.sourceId,
          sourceKind: source.sourceKind,
          startOffset,
          title: source.title,
          url: source.sourceKind === 'web' ? source.finalUrl : undefined,
        })
      );
    }
    const quoted = quotes.join(' ');

    for (const figure of quotes.length ? readFigures(text) : []) {
      if (quoted.includes(figure)) continue;
      issues.push({
        claimId,
        code: 'claim-number-mismatch',
        message: `Claim "${claimId}" states figure "${figure}" not present in its verified source quotes.`,
      });
    }
  }
  const unique = (values: ReadonlyArray<string | undefined>) =>
    [...new Set(values.filter((value) => value !== undefined))].sort();

  return {
    issues,
    ok: !issues.length,
    reportDigestSha256: computeResearchReportDigestSha256(report),
    verifiedCitationKeys: unique(verified.map((item) => item.citationKey)),
    verifiedCitations: verified,
    verifiedCount: verified.length,
    verifiedUrls: unique(verified.map((item) => item.url)),
  };
}
