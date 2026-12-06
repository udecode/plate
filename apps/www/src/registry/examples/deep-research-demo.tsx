'use client';

import { GlobeIcon, PlayIcon, SlidersHorizontalIcon } from 'lucide-react';
import type { Value } from 'platejs';
import { EditorRoot, useCreateEditor } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '@/components/ui/sheet';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import {
  type DeepResearchRunProducer,
  DEEP_RESEARCH_AUTHOR_ID,
  DeepResearchCitationKit,
  DeepResearchWorkspace,
  ResearchBudgetDial,
  ResearchPlanCard,
  ResearchProgressRail,
  useDeepResearchWorkspace,
} from '@/registry/components/editor/deep-research';
import { Editor, EditorContainer } from '@/registry/components/editor/editor';
import { ListKit } from '@/registry/components/editor/list';
import { SuggestionKit } from '@/registry/components/editor/suggestion';
import { SuggestionReviewBar } from '@/registry/components/editor/suggestion-review-bar';
import { UserDirectoryProvider } from '@/registry/components/editor/user-directory';
import {
  buildCitedPlateReportValue,
  createDemoDeepResearchFixtures,
  deepResearchSha256HexSync,
  normalizeResearchQuoteText,
} from '@/registry/lib/deep-research-engine';

const FIXTURES = createDemoDeepResearchFixtures();
const OWNER_ID = 'maya';
const USERS = {
  [DEEP_RESEARCH_AUTHOR_ID]: {
    id: DEEP_RESEARCH_AUTHOR_ID,
    name: 'Deep Research',
  },
  [OWNER_ID]: { id: OWNER_ID, name: 'Maya Chen' },
};

const PLUGINS = [
  ...BasicBlocksKit,
  ...BasicMarksKit,
  ...ListKit,
  ...SuggestionKit,
  ...DeepResearchCitationKit,
];

const INITIAL_VALUE = buildCitedPlateReportValue(
  FIXTURES.report
) as unknown as Value;

const produceFollowUpResearch: DeepResearchRunProducer = ({ budget, plan }) => {
  const quote =
    'requiring clients to re-check authorization boundaries across every 302 hop and never forward credentials across origins';
  const normalizedQuote = normalizeResearchQuoteText(quote);
  const s1 = FIXTURES.sources[0];
  return {
    report: {
      claims: [
        {
          citationKeys: [s1.citationKey],
          claimId: `followup-${plan.revision}`,
          evidences: [
            {
              citationKey: s1.citationKey,
              claimedQuote: quote,
              snippetSha256: deepResearchSha256HexSync(normalizedQuote),
              sourceContentSha256: s1.contentSha256,
              sourceId: s1.sourceId,
              sourceKind: 'web',
              url: s1.sourceKind === 'web' ? s1.finalUrl : undefined,
            },
          ],
          text: `Follow-up (${budget.effort} mode): every 302 redirect hop re-runs domain allowlists and SSRF pinning without forwarding credentials.`,
        },
      ],
      runId: `dr_followup_${plan.revision}`,
      summary: 'Follow-up verified finding appended as a tracked suggestion.',
      title: `Follow-up Findings (${plan.title})`,
    },
    sources: FIXTURES.sources,
    steps: FIXTURES.steps,
  };
};

export default function DeepResearchDemo() {
  const [sheetOpen, setSheetOpen] = React.useState(false);
  const [activeTab, setActiveTab] = React.useState<'plan' | 'rail'>('plan');

  const editor = useCreateEditor({
    initialValue: INITIAL_VALUE,
    plugins: PLUGINS,
    userId: OWNER_ID,
  });

  const research = useDeepResearchWorkspace({
    editor,
    initialPlan: FIXTURES.plan,
    initialReport: FIXTURES.report,
    initialSources: FIXTURES.sources,
    initialSteps: FIXTURES.steps,
    orgPolicy: FIXTURES.orgPolicy,
    produce: produceFollowUpResearch,
  });

  const handleRun = () => {
    void research.runPlan();
    setActiveTab('rail');
  };

  return (
    <UserDirectoryProvider initialUsers={USERS}>
      <EditorRoot editor={editor}>
        <DeepResearchWorkspace
          bibliography={research.bibliography}
          invalidatedKeys={research.invalidatedKeys}
          sources={research.sources}
          verification={research.verification}
        >
          <div
            className="flex h-full min-h-[640px] flex-col bg-background"
            data-slot="deep-research-demo"
          >
            <header className="flex h-12 shrink-0 items-center gap-2 border-b px-3">
              <GlobeIcon className="size-4 shrink-0 text-muted-foreground" />
              <h1 className="min-w-0 flex-1 truncate text-sm font-semibold">
                Deep Research Brief
                <span
                  className="ml-2 hidden font-normal text-muted-foreground xl:inline"
                  role="status"
                >
                  {research.statusMessage ??
                    `${research.verification.verifiedCount} verified citations · click any [1] pill to inspect`}
                </span>
              </h1>
              <div className="hidden md:block">
                <ResearchBudgetDial
                  budget={research.budget}
                  clampedFields={research.clampedFields}
                  onEffortChange={research.setEffort}
                  orgPolicy={FIXTURES.orgPolicy}
                />
              </div>
              <Button
                data-action="run-deep-research"
                disabled={research.running}
                onClick={handleRun}
                size="sm"
              >
                <PlayIcon className="size-3.5" />
                Run<span className="hidden sm:inline"> Research</span>
              </Button>
              <Sheet onOpenChange={setSheetOpen} open={sheetOpen}>
                <SheetTrigger asChild>
                  <Button
                    aria-label="Open Research Plan and Progress Rail"
                    size="sm"
                    variant="outline"
                  >
                    <SlidersHorizontalIcon className="size-3.5" />
                    <span className="hidden sm:inline">Plan & Rail</span>
                  </Button>
                </SheetTrigger>
                <SheetContent className="w-full gap-0 overflow-y-auto sm:max-w-xl">
                  <SheetHeader>
                    <SheetTitle>Deep Research Planner & Rail</SheetTitle>
                    <SheetDescription>
                      Edit steps before running, tune Effort or Persistent mode,
                      and inspect source traces and blocked egress checks.
                    </SheetDescription>
                  </SheetHeader>
                  <Tabs
                    className="px-4 pb-6"
                    onValueChange={(v) => setActiveTab(v as 'plan' | 'rail')}
                    value={activeTab}
                  >
                    <TabsList className="w-full">
                      <TabsTrigger value="plan">
                        Research Plan ({research.plan.steps.length})
                      </TabsTrigger>
                      <TabsTrigger value="rail">
                        Progress Rail ({research.steps.length})
                      </TabsTrigger>
                    </TabsList>
                    <TabsContent className="pt-3" value="plan">
                      <ResearchPlanCard
                        budget={research.budget}
                        clampedFields={research.clampedFields}
                        onApprove={() => {
                          void research.runPlan();
                          setActiveTab('rail');
                        }}
                        onEffortChange={research.setEffort}
                        onPlanChange={research.setPlan}
                        orgPolicy={FIXTURES.orgPolicy}
                        plan={research.plan}
                        running={research.running}
                      />
                    </TabsContent>
                    <TabsContent className="pt-3" value="rail">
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
                        verification={research.verification}
                      />
                    </TabsContent>
                  </Tabs>
                </SheetContent>
              </Sheet>
            </header>
            <SuggestionReviewBar />
            <div className="relative flex min-h-0 flex-1">
              <EditorContainer className="flex-1 bg-background">
                <Editor
                  aria-label="Deep Research Report"
                  className="mx-auto max-w-3xl px-6 pt-8 pb-72 text-[16px] leading-[1.7] sm:px-12"
                  variant="none"
                />
              </EditorContainer>
            </div>
          </div>
        </DeepResearchWorkspace>
      </EditorRoot>
    </UserDirectoryProvider>
  );
}
