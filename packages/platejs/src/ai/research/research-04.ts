import { sha256HexSync } from '../../internal/edge-crypto';
import {
  canonicalizeDeepResearchJson,
  DEEP_RESEARCH_MIN_QUOTE_CHARS,
  isValidResearchCitationKey,
  type ResearchBibliographyEntry,
  type ResearchCitationEvidence,
  type ResearchCitationIssue,
  type ResearchCitationVerificationResult,
  type ResearchClaim,
  type ResearchReportDraft,
  type ResearchSourceRecord,
  type ResearchStepKind,
  type ResearchStepRecord,
  type ResearchTraceEntry,
  type VerifiedCitationRecord,
} from './research-01';
import {
  computeResearchReportDigestSha256,
  extractNumericTokens,
  normalizeResearchQuoteText,
} from './research-03';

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

/** Walks a Plate document tree to inventory introduced citation keys and external URLs. */
export function extractDocumentCitationsAndUrls(nodes: unknown): Readonly<{
  citationKeys: readonly string[];
  introducedDigestSha256: string;
  plainText: string;
  urls: readonly string[];
}> {
  const keys = new Set<string>();
  const urls = new Set<string>();
  const textParts: string[] = [];

  const visit = (node: unknown, depth = 0): void => {
    if (depth > 48 || !node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const child of node) visit(child, depth + 1);
      return;
    }
    const rec = node as Record<string, unknown>;
    if (typeof rec.text === 'string') {
      textParts.push(rec.text);
    }
    if (rec.type === 'citation' && Array.isArray(rec.keys)) {
      for (const k of rec.keys) {
        if (typeof k === 'string') keys.add(k);
      }
    }
    if (typeof rec.url === 'string' && /^https?:/i.test(rec.url.trim())) {
      urls.add(rec.url.trim());
    }
    if (Array.isArray(rec.children)) {
      for (const child of rec.children) visit(child, depth + 1);
    }
  };

  visit(nodes);
  const plainText = normalizeResearchQuoteText(textParts.join(' '));
  const sortedKeys = [...keys].sort();
  const sortedUrls = [...urls].sort();
  const introducedDigestSha256 = sha256HexSync(
    canonicalizeDeepResearchJson({
      citationKeys: sortedKeys,
      plainText,
      urls: sortedUrls,
    })
  );

  return {
    citationKeys: sortedKeys,
    introducedDigestSha256,
    plainText,
    urls: sortedUrls,
  };
}

/** Converts captured research sources into formatted bibliography entries. */
export function sourcesToBibliographyEntries(
  sources: readonly ResearchSourceRecord[]
): readonly ResearchBibliographyEntry[] {
  return sources.map((source) =>
    source.sourceKind === 'web'
      ? {
          authors: [{ literal: source.domain }],
          containerTitle: source.domain,
          id: source.citationKey,
          title: source.title,
          type: 'misc' as const,
          url: source.finalUrl,
          year: String(new Date(source.fetchedAtMs).getUTCFullYear()),
        }
      : {
          authors: [{ literal: 'Workspace' }],
          containerTitle: `Workspace · ${source.docId}`,
          id: source.citationKey,
          title: source.title,
          type: 'techreport' as const,
          year: String(new Date(source.authorizedAtMs).getUTCFullYear()),
        }
  );
}

const STEP_TOOL_NAMES: Readonly<Record<ResearchStepKind, string>> = {
  fetch: 'research_fetch',
  publish: 'research_publish',
  search: 'research_search',
  spotlight: 'research_spotlight',
  synthesize: 'research_synthesize',
  verify_citations: 'research_verify',
  workspace_read: 'research_workspace_read',
};

/** Projects persisted research steps into UI trace entries for the progress rail. */
export function buildResearchTraceEntries(
  runId: string,
  steps: readonly ResearchStepRecord[]
): readonly ResearchTraceEntry[] {
  return steps.map((step) => {
    const status: ResearchTraceEntry['status'] =
      step.status === 'completed'
        ? 'done'
        : step.status === 'blocked'
          ? 'denied'
          : step.status === 'failed' || step.status === 'unknown_outcome'
            ? 'error'
            : 'running';

    return {
      actor: step.actor ?? `agent:research:${runId}`,
      count: step.sourceCount,
      id: `${runId}:step:${step.stepIndex}:${step.effectId}`,
      policyCode: step.policyCode,
      status,
      summary: step.detail ?? step.title,
      tool: STEP_TOOL_NAMES[step.kind],
      ts: step.completedAtMs ?? step.startedAtMs,
    };
  });
}

/** Compiles a verified research report draft into a Plate Slate document value with citation nodes. */
export function buildCitedPlateReportValue(
  report: ResearchReportDraft,
  options?: Readonly<{
    includeSummary?: boolean;
  }>
): ReadonlyArray<Record<string, unknown>> {
  const blocks: Array<Record<string, unknown>> = [
    {
      children: [{ text: report.title }],
      id: `dr-title-${report.runId}`,
      level: 2,
      type: 'heading',
    },
  ];

  if (options?.includeSummary !== false && report.summary.trim().length > 0) {
    blocks.push({
      children: [{ text: report.summary.trim() }],
      id: `dr-summary-${report.runId}`,
      type: 'paragraph',
    });
  }

  const claimById = new Map<string, ResearchClaim>();
  for (const c of report.claims) claimById.set(c.claimId, c);

  const pushClaimParagraph = (claim: ResearchClaim): void => {
    const children: Array<Record<string, unknown>> = [
      { text: `${claim.text.trim()} ` },
    ];
    for (let i = 0; i < claim.citationKeys.length; i += 1) {
      const key = claim.citationKeys[i];
      children.push({
        children: [{ text: '' }],
        form: 'parenthetical',
        keys: [key],
        type: 'citation',
      });
      if (i < claim.citationKeys.length - 1) {
        children.push({ text: ' ' });
      }
    }
    children.push({ text: '' });
    blocks.push({
      children,
      id: `dr-claim-${claim.claimId}`,
      type: 'paragraph',
    });
  };

  if (report.sections && report.sections.length > 0) {
    const emitted = new Set<string>();
    for (let sIdx = 0; sIdx < report.sections.length; sIdx += 1) {
      const section = report.sections[sIdx];
      blocks.push({
        children: [{ text: section.heading }],
        id: `dr-sec-${sIdx}`,
        level: 3,
        type: 'heading',
      });
      for (const claimId of section.claimIds) {
        const claim = claimById.get(claimId);
        if (claim) {
          pushClaimParagraph(claim);
          emitted.add(claimId);
        }
      }
    }
    for (const claim of report.claims) {
      if (!emitted.has(claim.claimId)) pushClaimParagraph(claim);
    }
  } else {
    for (const claim of report.claims) {
      pushClaimParagraph(claim);
    }
  }

  return blocks;
}

/** Renders a research report draft into Markdown with inline citation references. */
export function buildCitedReportMarkdown(report: ResearchReportDraft): string {
  const lines: string[] = [`## ${report.title}`, ''];
  if (report.summary.trim().length > 0) {
    lines.push(report.summary.trim(), '');
  }

  const formatClaim = (claim: ResearchClaim): string => {
    const pills = claim.citationKeys
      .map((k) => `[@${k}](cite:${encodeURIComponent(k)})`)
      .join(' ');
    return `${claim.text.trim()} ${pills}`;
  };

  const claimById = new Map<string, ResearchClaim>();
  for (const c of report.claims) claimById.set(c.claimId, c);

  if (report.sections && report.sections.length > 0) {
    const emitted = new Set<string>();
    for (const section of report.sections) {
      lines.push(`### ${section.heading}`, '');
      for (const claimId of section.claimIds) {
        const claim = claimById.get(claimId);
        if (claim) {
          lines.push(formatClaim(claim), '');
          emitted.add(claimId);
        }
      }
    }
    for (const claim of report.claims) {
      if (!emitted.has(claim.claimId)) lines.push(formatClaim(claim), '');
    }
  } else {
    for (const claim of report.claims) {
      lines.push(formatClaim(claim), '');
    }
  }

  return lines.join('\n').trim();
}
