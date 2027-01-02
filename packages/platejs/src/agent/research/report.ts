import { sha256HexSync } from '../../internal/edge-crypto';
import { isRecord } from '../../internal/engine-kit';
import { strictJson } from '../canonical-json';
import { defined } from '../shared';
import type {
  ResearchClaim,
  ResearchReportDraft,
  ResearchSourceRecord,
} from './citations';
import type { ResearchProviderKind, ResearchStepKind } from './plan';
import { normalizeResearchQuoteText } from './web-content';

const MAX_DOCUMENT_DEPTH = 48;

/** One step that a run took or that a policy stopped. */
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
  status:
    | 'blocked'
    | 'completed'
    | 'failed'
    | 'pending'
    | 'running'
    | 'skipped'
    | 'unknown_outcome';
  stepIndex: number;
  title: string;
}>;

type TraceEntry = Readonly<{
  actor: string;
  count?: number;
  id: string;
  policyCode?: string;
  status: 'denied' | 'done' | 'error' | 'running';
  summary?: string;
  tool: string;
  ts: number;
}>;

type BibliographyEntry = Readonly<{
  authors: ReadonlyArray<Readonly<{ literal: string }>>;
  containerTitle?: string;
  id: string;
  title: string;
  type: 'misc' | 'techreport';
  url?: string;
  year?: string;
}>;

/** What a document says, cites and links to, with a digest of it all. */
export function extractDocumentCitationsAndUrls(nodes: unknown): Readonly<{
  citationKeys: readonly string[];
  introducedDigestSha256: string;
  plainText: string;
  urls: readonly string[];
}> {
  const keys = new Set<string>();
  const links = new Set<string>();
  const texts: string[] = [];
  const visit = (node: unknown, depth: number): void => {
    if (depth > MAX_DOCUMENT_DEPTH) return;
    if (Array.isArray(node)) {
      for (const child of node) visit(child, depth + 1);
    }
    if (!isRecord(node)) return;
    if (typeof node.text === 'string') texts.push(node.text);
    if (node.type === 'citation' && Array.isArray(node.keys)) {
      for (const key of node.keys) if (typeof key === 'string') keys.add(key);
    }
    if (typeof node.url === 'string' && /^https?:/i.test(node.url.trim())) {
      links.add(node.url.trim());
    }
    if (Array.isArray(node.children)) {
      for (const child of node.children) visit(child, depth + 1);
    }
  };

  visit(nodes, 0);
  const plainText = normalizeResearchQuoteText(texts.join(' '));
  const citationKeys = [...keys].sort();
  const urls = [...links].sort();

  return {
    citationKeys,
    introducedDigestSha256: sha256HexSync(
      strictJson({ citationKeys, plainText, urls })
    ),
    plainText,
    urls,
  };
}

const yearOf = (ms: number): string => String(new Date(ms).getUTCFullYear());

/** The sources of a run as entries of a bibliography. */
export const sourcesToBibliographyEntries = (
  sources: readonly ResearchSourceRecord[]
): readonly BibliographyEntry[] =>
  sources.map((source) =>
    source.sourceKind === 'web'
      ? {
          authors: [{ literal: source.domain }],
          containerTitle: source.domain,
          id: source.citationKey,
          title: source.title,
          type: 'misc',
          url: source.finalUrl,
          year: yearOf(source.fetchedAtMs),
        }
      : {
          authors: [{ literal: 'Workspace' }],
          containerTitle: `Workspace · ${source.docId}`,
          id: source.citationKey,
          title: source.title,
          type: 'techreport',
          year: yearOf(source.authorizedAtMs),
        }
  );

const TRACE_STATUS: Readonly<
  Partial<Record<ResearchStepRecord['status'], TraceEntry['status']>>
> = {
  blocked: 'denied',
  completed: 'done',
  failed: 'error',
  unknown_outcome: 'error',
};

/** The steps of a run for a list of what an agent did. */
export const buildResearchTraceEntries = (
  runId: string,
  steps: readonly ResearchStepRecord[]
): readonly TraceEntry[] =>
  steps.map((step) =>
    defined({
      actor: step.actor ?? `agent:research:${runId}`,
      count: step.sourceCount,
      id: `${runId}:step:${step.stepIndex}:${step.effectId}`,
      policyCode: step.policyCode,
      status: TRACE_STATUS[step.status] ?? 'running',
      summary: step.detail ?? step.title,
      tool: `research_${step.kind === 'verify_citations' ? 'verify' : step.kind}`,
      ts: step.completedAtMs ?? step.startedAtMs,
    })
  );

type ReportPart =
  | Readonly<{ claim: ResearchClaim; kind: 'claim' }>
  | Readonly<{ heading: string; index: number; kind: 'heading' }>;

/** The sections with their claims, then the claims that no section holds. */
function layOut({ claims, sections = [] }: ResearchReportDraft): ReportPart[] {
  const byId = new Map(claims.map((claim) => [claim.claimId, claim]));
  const placed = new Set(sections.flatMap(({ claimIds }) => claimIds));

  return [
    ...sections.flatMap(({ claimIds, heading }, index): ReportPart[] => [
      { heading, index, kind: 'heading' },
      ...claimIds
        .map((id) => byId.get(id))
        .filter((claim) => claim !== undefined)
        .map((claim) => ({ claim, kind: 'claim' }) as const),
    ]),
    ...claims
      .filter(({ claimId }) => !placed.has(claimId))
      .map((claim) => ({ claim, kind: 'claim' }) as const),
  ];
}

/** A report as a Plate document, with a citation node for each source. */
export function buildCitedPlateReportValue(
  report: ResearchReportDraft,
  { includeSummary = true }: Readonly<{ includeSummary?: boolean }> = {}
): ReadonlyArray<Record<string, unknown>> {
  const summary = includeSummary ? report.summary.trim() : '';

  return [
    {
      children: [{ text: report.title }],
      id: `dr-title-${report.runId}`,
      level: 2,
      type: 'heading',
    },
    ...(summary
      ? [
          {
            children: [{ text: summary }],
            id: `dr-summary-${report.runId}`,
            type: 'paragraph',
          },
        ]
      : []),
    ...layOut(report).map((part) =>
      part.kind === 'heading'
        ? {
            children: [{ text: part.heading }],
            id: `dr-sec-${part.index}`,
            level: 3,
            type: 'heading',
          }
        : {
            children: [
              { text: `${part.claim.text.trim()} ` },
              ...part.claim.citationKeys.flatMap((key, i) => [
                ...(i ? [{ text: ' ' }] : []),
                {
                  children: [{ text: '' }],
                  form: 'parenthetical',
                  keys: [key],
                  type: 'citation',
                },
              ]),
              { text: '' },
            ],
            id: `dr-claim-${part.claim.claimId}`,
            type: 'paragraph',
          }
    ),
  ];
}

/** A report as Markdown, with a `cite:` link for each source. */
export function buildCitedReportMarkdown(report: ResearchReportDraft): string {
  const summary = report.summary.trim();

  return [
    `## ${report.title}`,
    ...(summary ? [summary] : []),
    ...layOut(report).map((part) =>
      part.kind === 'heading'
        ? `### ${part.heading}`
        : `${part.claim.text.trim()} ${part.claim.citationKeys
            .map((key) => `[@${key}](cite:${encodeURIComponent(key)})`)
            .join(' ')}`
    ),
  ]
    .join('\n\n')
    .trim();
}
