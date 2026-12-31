'use client';

import { PlayIcon, ShieldCheckIcon, SlidersHorizontalIcon } from 'lucide-react';
import { verifyResearchReportCitations } from 'platejs/agent/research';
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
import { CalloutKit } from '@/registry/components/editor/callout';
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
import { ListKit } from '@/registry/components/editor/list';
import { SuggestionKit } from '@/registry/components/editor/suggestion';
import { SuggestionReviewBar } from '@/registry/components/editor/suggestion-review-bar';
import { TableKit } from '@/registry/components/editor/table';
import { UserDirectoryProvider } from '@/registry/components/editor/user-directory';

import {
  DEEP_RESEARCH_DEMO_ORG_POLICY,
  NORTHWIND_PLAN,
  NORTHWIND_REPORT,
  NORTHWIND_SOC2,
  NORTHWIND_SOURCES,
  NORTHWIND_STEPS,
  northwindReviewValue,
} from './values/deep-research-presets';

const USERS = {
  [DEEP_RESEARCH_AUTHOR_ID]: { id: DEEP_RESEARCH_AUTHOR_ID, name: 'Research' },
  maya: { id: 'maya', name: 'Maya Chen' },
};
const plugins = [
  ...BasicBlocksKit,
  ...BasicMarksKit,
  ...CalloutKit,
  ...ListKit,
  ...TableKit,
  ...SuggestionKit,
  ...DeepResearchCitationKit,
];

const produceFollowUpResearch: DeepResearchRunProducer = ({ plan }) => ({
  report: {
    claims: [
      { ...NORTHWIND_SOC2.claim, claimId: `claim-soc2-${plan.revision}` },
    ],
    runId: `dr_northwind_followup_${plan.revision}`,
    summary: 'Follow-up finding from the Northwind SOC 2 report.',
    title: 'Follow-up: Northwind SOC 2 findings',
  },
  sources: [...NORTHWIND_SOURCES, NORTHWIND_SOC2.source],
  steps: NORTHWIND_STEPS,
});

export default function DeepResearchDemo() {
  const editor = useCreateEditor({
    initialValue: northwindReviewValue,
    plugins,
    userId: 'maya',
  });

  const research = useDeepResearchWorkspace({
    editor,
    initialPlan: NORTHWIND_PLAN,
    initialReport: NORTHWIND_REPORT,
    initialSources: NORTHWIND_SOURCES,
    initialSteps: NORTHWIND_STEPS.slice(0, 3),
    orgPolicy: DEEP_RESEARCH_DEMO_ORG_POLICY,
    produce: produceFollowUpResearch,
  });

  // The hook verifies only the latest run; keep the original brief's pills verified beside the follow-up.
  const followUp = research.report !== NORTHWIND_REPORT;
  const verification = followUp
    ? verifyResearchReportCitations(
        {
          ...NORTHWIND_REPORT,
          claims: [...NORTHWIND_REPORT.claims, ...research.report.claims],
        },
        research.sources
      )
    : research.verification;

  const status = research.running
    ? 'Reading the Northwind SOC 2 report...'
    : !followUp
      ? `Renewal due Jan 31 · ${verification.verifiedCount} verified citations`
      : research.verification.ok
        ? `Follow-up suggested · ${verification.verifiedCount} verified citations`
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
                    aria-label="Open plan and sources"
                    className="extend-touch-target"
                    size="sm"
                    variant="outline"
                  >
                    <SlidersHorizontalIcon className="size-3.5" />
                    <span className="hidden sm:inline">Plan &amp; sources</span>
                  </Button>
                </SheetTrigger>
                <SheetContent
                  aria-describedby={undefined}
                  className="w-full gap-0 overflow-y-auto sm:max-w-xl"
                >
                  <SheetHeader>
                    <SheetTitle>Plan &amp; sources</SheetTitle>
                  </SheetHeader>
                  <div className="flex flex-col gap-4 px-4 pb-6">
                    <ResearchPlanCard
                      budget={research.budget}
                      clampedFields={research.clampedFields}
                      completed={followUp && !research.running}
                      onApprove={() => void research.runPlan()}
                      onEffortChange={research.setEffort}
                      onPlanChange={research.setPlan}
                      orgPolicy={DEEP_RESEARCH_DEMO_ORG_POLICY}
                      plan={research.plan}
                      running={research.running}
                    />
                    <ResearchProgressRail
                      budget={research.budget}
                      costMicrosUsd={research.costMicrosUsd}
                      onRecheckCitations={
                        research.recheckCitationsAgainstEditor
                      }
                      plannedStepCount={
                        research.plan.steps.filter((s) => s.enabled).length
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
              <p className="mx-auto flex max-w-3xl items-center gap-1.5 px-6 pt-6 text-xs text-muted-foreground sm:px-12">
                <ShieldCheckIcon className="size-3.5 text-emerald-600 dark:text-emerald-400" />
                Researched · {research.sources.length} verified sources · GDPR &
                vendor policy
              </p>
              <Editor
                aria-label="Vendor review brief"
                className="mx-auto max-w-3xl px-6 pt-1 pb-72 text-[16px] leading-[1.7] sm:px-12 [&_:is(th,td):last-child]:w-px [&_:is(th,td):last-child]:whitespace-nowrap [&_:is(th,td):nth-child(2)]:w-24 sm:[&_:is(th,td):nth-child(2)]:w-32 [&_[data-editor-node=element]:has([data-table-scroll-frame])]:pe-0 [&_[data-table-scroll]]:py-2 [&_h1]:mt-2 [&_table]:table-auto"
                variant="none"
              />
            </EditorContainer>
          </div>
        </DeepResearchWorkspace>
      </EditorRoot>
    </UserDirectoryProvider>
  );
}
