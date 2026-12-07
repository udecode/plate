'use client';

import { PlayIcon, SlidersHorizontalIcon } from 'lucide-react';
import type { Value } from 'platejs';
import { EditorRoot, useCreateEditor } from 'platejs/react';

import { Button } from '@/components/ui/button';
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '@/components/ui/sheet';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import {
  type DeepResearchRunProducer,
  DEEP_RESEARCH_AUTHOR_ID,
  DeepResearchCitationKit,
  DeepResearchWorkspace,
  ResearchPlanCard,
  ResearchProgressRail,
  useDeepResearchWorkspace,
} from '@/registry/components/editor/deep-research';
import { Editor, EditorContainer } from '@/registry/components/editor/editor';
import { SuggestionKit } from '@/registry/components/editor/suggestion';
import { SuggestionReviewBar } from '@/registry/components/editor/suggestion-review-bar';
import { UserDirectoryProvider } from '@/registry/components/editor/user-directory';
import {
  type ResearchClaim,
  type ResearchSourceRecord,
  buildCitedPlateReportValue,
  createDemoDeepResearchFixtures,
  createResearchPlan,
  DEEP_RESEARCH_EXTRACTOR_VERSION,
  deepResearchSha256HexSync,
  normalizeResearchQuoteText,
  verifyResearchReportCitations,
} from '@/registry/lib/deep-research-engine';

const NOW = 1_796_500_000_000;
const USERS = {
  [DEEP_RESEARCH_AUTHOR_ID]: { id: DEEP_RESEARCH_AUTHOR_ID, name: 'Research' },
  maya: { id: 'maya', name: 'Maya Chen' },
};
const plugins = [
  ...BasicBlocksKit,
  ...BasicMarksKit,
  ...SuggestionKit,
  ...DeepResearchCitationKit,
];

// Each entry is one captured source; its full text is the quote the claim cites.
const ENTRIES = [
  {
    fact: 'Northwind must report any breach to us fast enough for our team to notify the regulator within 72 hours.',
    key: 'gdpr-art-33',
    text: 'The controller shall without undue delay and, where feasible, not later than 72 hours after having become aware of it, notify the personal data breach to the supervisory authority.',
    title: 'GDPR Article 33: Notification of a personal data breach',
    url: 'https://gdpr-info.eu/art-33-gdpr/',
  },
  {
    fact: 'The data processing agreement must require our written approval before Northwind adds any sub-processor.',
    key: 'gdpr-art-28',
    text: 'The processor shall not engage another processor without prior specific or general written authorisation of the controller.',
    title: 'GDPR Article 28: Processor',
    url: 'https://gdpr-info.eu/art-28-gdpr/',
  },
  {
    fact: 'Our vendor policy requires AES-256 encryption at rest, SAML single sign-on, and a penetration test from the last 12 months.',
    key: 'vendor-security-policy',
    text: 'Any vendor that stores or processes customer data must encrypt it at rest with AES-256, support SAML single sign-on for every employee account, and share a penetration test report from the last 12 months.',
    title: 'Vendor Security Policy',
  },
  {
    fact: 'The Northwind SOC 2 report lists three sub-processors added after our agreement was signed, so the renewal needs an updated sub-processor schedule.',
    key: 'northwind-soc2',
    text: 'Section 5 of the SOC 2 report lists three sub-processors that were added after the current data processing agreement was signed.',
    title: 'Northwind Analytics SOC 2 Type II report',
  },
].map(({ fact, key, text, title, url }) => {
  const shared = {
    canonicalText: normalizeResearchQuoteText(text),
    citationKey: key,
    contentSha256: deepResearchSha256HexSync(normalizeResearchQuoteText(text)),
    sourceId: `src_${key}`,
    title,
  };
  const workspace = { docId: key, revision: 'rev-3' };
  const source: ResearchSourceRecord = url
    ? {
        ...shared,
        byteLength: text.length,
        domain: 'gdpr-info.eu',
        egressVerified: true,
        extractorVersion: DEEP_RESEARCH_EXTRACTOR_VERSION,
        fetchedAtMs: NOW,
        finalUrl: url,
        requestedUrl: url,
        sourceKind: 'web',
        strippedHiddenBlocks: 0,
        taint: 'untrusted-web',
      }
    : {
        ...shared,
        ...workspace,
        aclAuthorized: true,
        authorizedAtMs: NOW,
        cloudSafePrivate: false,
        confidential: false,
        sourceKind: 'workspace',
      };
  const evidence = {
    citationKey: key,
    claimedQuote: text,
    snippetSha256: shared.contentSha256,
    sourceContentSha256: shared.contentSha256,
    sourceId: shared.sourceId,
    sourceKind: source.sourceKind,
  };
  const claim: ResearchClaim = {
    citationKeys: [key],
    claimId: `claim-${key}`,
    evidences: [url ? { ...evidence, url } : { ...evidence, ...workspace }],
    text: fact,
  };
  return { claim, source };
});
const [GDPR_33, GDPR_28, POLICY, SOC2] = ENTRIES;
const BRIEF = [GDPR_33, GDPR_28, POLICY];
const SOURCES = BRIEF.map((e) => e.source);

const REPORT = {
  claims: BRIEF.map((e) => e.claim),
  runId: 'dr_northwind',
  summary:
    'Northwind renewal brief, checked against GDPR and our vendor policy.',
  title: 'Vendor Review: Northwind Analytics',
};
const initialValue = buildCitedPlateReportValue(REPORT) as unknown as Value;

const ALL_STEPS = (
  [
    ['search', 'Search GDPR processor duties', 'Found Articles 28 and 33'],
    ['workspace_read', 'Read Vendor Security Policy', 'Workspace doc, rev 3'],
    ['verify_citations', 'Verify quotes', 'Every quote matches its source'],
    ['workspace_read', 'Read Northwind SOC 2', 'Found 3 new sub-processors'],
  ] as const
).map(([kind, title, detail], stepIndex) => ({
  costMicrosUsd: 20_000,
  detail,
  effectId: `step-${stepIndex}`,
  kind,
  startedAtMs: NOW + stepIndex * 4000,
  status: 'completed' as const,
  stepIndex,
  title,
}));
const PLAN = createResearchPlan({
  planId: 'plan_northwind',
  prompt: 'Check the Northwind renewal against GDPR and our vendor policy.',
  steps: ALL_STEPS.map((s) => ({ ...s, enabled: true, id: s.effectId })),
  title: 'Northwind Analytics renewal review',
});
const ORG_POLICY = createDemoDeepResearchFixtures().orgPolicy;

const produceFollowUpResearch: DeepResearchRunProducer = ({ plan }) => ({
  report: {
    claims: [{ ...SOC2.claim, claimId: `claim-soc2-${plan.revision}` }],
    runId: `dr_northwind_followup_${plan.revision}`,
    summary: 'Follow-up finding from the Northwind SOC 2 report.',
    title: 'Follow-up: Northwind SOC 2 findings',
  },
  sources: [...SOURCES, SOC2.source],
  steps: ALL_STEPS,
});

export default function DeepResearchDemo() {
  const editor = useCreateEditor({ initialValue, plugins, userId: 'maya' });

  const research = useDeepResearchWorkspace({
    editor,
    initialPlan: PLAN,
    initialReport: REPORT,
    initialSources: SOURCES,
    initialSteps: ALL_STEPS.slice(0, 3),
    orgPolicy: ORG_POLICY,
    produce: produceFollowUpResearch,
  });

  // The hook verifies only the latest run; keep the original brief's pills verified beside the follow-up.
  const followUp = research.report !== REPORT;
  const verification = followUp
    ? verifyResearchReportCitations(
        { ...REPORT, claims: [...REPORT.claims, ...research.report.claims] },
        research.sources
      )
    : research.verification;

  const status = research.running
    ? 'Reading the Northwind SOC 2 report...'
    : !followUp
      ? `${verification.verifiedCount} verified citations · Click any [1] pill`
      : research.verification.ok
        ? 'Follow-up suggested · Review below'
        : research.statusMessage;

  return (
    <UserDirectoryProvider initialUsers={USERS}>
      <EditorRoot editor={editor}>
        <DeepResearchWorkspace
          bibliography={research.bibliography}
          invalidatedKeys={research.invalidatedKeys}
          sources={research.sources}
          verification={verification}
        >
          <div className="flex h-full min-h-[640px] flex-col bg-background">
            <header className="flex h-12 shrink-0 items-center gap-2 border-b px-3">
              <div className="min-w-0 flex-1 leading-tight">
                <h1 className="truncate text-sm font-semibold">
                  Vendor Review: Northwind
                </h1>
                <output className="block truncate text-xs text-muted-foreground">
                  {status}
                </output>
              </div>
              <Button
                className="extend-touch-target"
                data-action="run-deep-research"
                disabled={research.running}
                onClick={() => void research.runPlan()}
                size="sm"
              >
                <PlayIcon className="size-3.5" />
                Run<span className="hidden sm:inline"> Research</span>
              </Button>
              <Sheet>
                <SheetTrigger asChild>
                  <Button
                    aria-label="Open research plan and progress"
                    className="extend-touch-target"
                    size="sm"
                    variant="outline"
                  >
                    <SlidersHorizontalIcon className="size-3.5" />
                    <span className="hidden sm:inline">Plan & Rail</span>
                  </Button>
                </SheetTrigger>
                <SheetContent
                  aria-describedby={undefined}
                  className="w-full gap-0 overflow-y-auto sm:max-w-xl"
                >
                  <SheetHeader>
                    <SheetTitle>Research plan and progress</SheetTitle>
                  </SheetHeader>
                  <div className="flex flex-col gap-4 px-4 pb-6">
                    <ResearchPlanCard
                      budget={research.budget}
                      clampedFields={research.clampedFields}
                      onApprove={() => void research.runPlan()}
                      onEffortChange={research.setEffort}
                      onPlanChange={research.setPlan}
                      orgPolicy={ORG_POLICY}
                      plan={research.plan}
                      running={research.running}
                    />
                    <ResearchProgressRail
                      budget={research.budget}
                      costMicrosUsd={research.costMicrosUsd}
                      onRecheckCitations={
                        research.recheckCitationsAgainstEditor
                      }
                      runId={research.report.runId}
                      sources={research.sources}
                      steps={research.steps}
                      taintState={research.taintState}
                      verification={verification}
                    />
                  </div>
                </SheetContent>
              </Sheet>
            </header>
            <SuggestionReviewBar />
            <EditorContainer className="min-h-0 flex-1 bg-background">
              <Editor
                aria-label="Vendor review brief"
                className="mx-auto max-w-3xl px-6 pt-8 pb-72 text-[16px] leading-[1.7] sm:px-12"
                variant="none"
              />
            </EditorContainer>
          </div>
        </DeepResearchWorkspace>
      </EditorRoot>
    </UserDirectoryProvider>
  );
}
