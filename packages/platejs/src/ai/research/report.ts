import { sha256HexSync } from '../../internal/edge-crypto';
import type {
  ResearchSourceRecord,
  ResearchCitationVerificationResult,
  ResearchReportDraft,
  ResearchClaim,
} from './citations';
import type { ResearchTaintState } from './egress';
import { canonicalizeDeepResearchJson } from './identity';
import type {
  ResearchStepKind,
  ResearchProviderKind,
  ResearchStepStatus,
  ResearchBudget,
  ResearchPlan,
  ResearchRunStatus,
} from './plan';
import { normalizeResearchQuoteText } from './web-content';

/** Completed or blocked execution step persisted in a Deep Research run checkpoint log. */
export type ResearchStepRecord = Readonly<{
  actor?: string;
  completedAtMs?: number;
  costMicrosUsd: number;
  detail?: string;
  effectId: string;
  kind: ResearchStepKind;
  policyCode?: string;
  provider?: ResearchProviderKind;
  sourceCount?: number;
  startedAtMs: number;
  status: ResearchStepStatus;
  stepIndex: number;
  title: string;
}>;

/** Timeline trace item projected from research steps for progress rail rendering. */
export type ResearchTraceEntry = Readonly<{
  actor: string;
  count?: number;
  id: string;
  policyCode?: string;
  status: 'denied' | 'done' | 'error' | 'running';
  summary?: string;
  tool: string;
  ts: number;
}>;

/** CSL-style bibliography item projected from captured web and workspace sources. */
export type ResearchBibliographyEntry = Readonly<{
  authors: ReadonlyArray<Readonly<{ literal: string }>>;
  containerTitle?: string;
  id: string;
  title: string;
  type: 'misc' | 'techreport';
  url?: string;
  year?: string;
}>;

/** Consolidated run snapshot summarizing budget consumption, plan, steps, and report state. */
export type DeepResearchRunSummary = Readonly<{
  budget: ResearchBudget;
  costMicrosUsd: number;
  fetchesUsed: number;
  plan: ResearchPlan;
  planDigestSha256: string;
  queriesUsed: number;
  runId: string;
  sources: readonly ResearchSourceRecord[];
  status: ResearchRunStatus;
  steps: readonly ResearchStepRecord[];
  stepsUsed: number;
  taintState: ResearchTaintState;
  verification?: ResearchCitationVerificationResult;
}>;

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
