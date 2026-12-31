'use client';

import { LockIcon, ShieldCheckIcon } from 'lucide-react';
import type { NodeJSON } from 'platejs';
import { rootsReplace } from 'platejs';
import { createAudioButtonNode } from 'platejs/labs/doc-audio';
import { EditorRoot, useCreateEditor } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import {
  DocAudioKit,
  DocAudioPlayer,
  VoiceTypingBar,
} from '@/registry/components/editor/doc-audio';
import { Editor, EditorContainer } from '@/registry/components/editor/editor';
import { ListKit } from '@/registry/components/editor/list';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/registry/components/editor/popover';

const text = (value: string, marks: Record<string, boolean> = {}) => ({
  ...marks,
  text: value,
});
const p = (id: string, ...children: NodeJSON[]) => ({
  children,
  id,
  type: 'paragraph',
});
const h = (id: string, value: string, level = 2) => ({
  children: [text(value)],
  id,
  level,
  type: 'heading',
});
const li = (id: string, lead: string, rest: string) => ({
  children: [text(lead, { bold: true }), text(rest)],
  id,
  indent: 1,
  listType: 'bulleted',
  type: 'paragraph',
});
const audio = (props: Parameters<typeof createAudioButtonNode>[0]) =>
  createAudioButtonNode(props) as unknown as NodeJSON;

type TabKey = 'exec' | 'overview' | 'restricted';

const TAB_OPTIONS: ReadonlyArray<{
  readonly id: TabKey;
  readonly label: string;
}> = [
  { id: 'overview', label: 'Launch Overview' },
  { id: 'exec', label: 'Executive Summary' },
  { id: 'restricted', label: 'Pricing' },
];

/** Blocks hidden from the external audience, in view and in playback. */
const INTERNAL_ONLY_IDS = new Set([
  'exec-h-internal',
  'exec-internal',
  'ov-h-board',
  'ov-board',
]);

const TAB_CONTENT: Record<TabKey, readonly NodeJSON[]> = {
  exec: [
    h('exec-h1', 'Executive Summary', 1),
    p(
      'exec-meta',
      text(
        'Review:\u00A0Q4\u00A0Launch · Updated:\u00A0Oct\u00A024 · Status:\u00A0Green'
      )
    ),
    p(
      'exec-audio',
      text(''),
      audio({
        label: '2-Speaker Brief',
        mode: 'overview',
        targetTabId: 'exec',
        voiceStyle: 'explainer',
      }),
      text('')
    ),
    h('exec-h-readiness', '1. Launch readiness'),
    p(
      'exec-p1',
      text(
        'Launch readiness is green across product, support, and billing. The one open risk is the data migration for our 30 largest accounts, which finishes on Nov 5.'
      )
    ),
    li('exec-li1', 'Revenue:', ' $2.4M in new ARR within 90 days of GA.'),
    li(
      'exec-li2',
      'Adoption:',
      ' 60% of active teams on the new workspace by the end of Q4.'
    ),
    li(
      'exec-li3',
      'Top risk:',
      ' enterprise migrations slipping past GA. A dedicated on-call rotation covers them through Nov 19.'
    ),
    h('exec-h-internal', '2. Investor update (internal)'),
    p(
      'exec-internal',
      text(
        'The board approved a 15% go-to-market headcount increase, funded from the Series B. Keep hiring plans private until the round is announced on Dec\u00A03.'
      )
    ),
  ],
  overview: [
    h('ov-h1', 'Q4 Product Launch Brief', 1),
    p(
      'ov-meta',
      text(
        'Owner:\u00A0Maya\u00A0Lin · Target\u00A0GA:\u00A0Nov\u00A012 · Status:\u00A0On\u00A0track'
      )
    ),
    p(
      'ov-audio',
      text(''),
      audio({
        label: 'Audio Summary',
        mode: 'summary',
        targetTabId: 'overview',
        voiceStyle: 'narrator',
      }),
      text(' '),
      audio({
        label: '2-Speaker Overview',
        mode: 'overview',
        targetTabId: 'overview',
        voiceStyle: 'explainer',
      }),
      text('')
    ),
    h('ov-h-rollout', '1. Rollout schedule'),
    p(
      'ov-rollout',
      text(
        'We ship in three gates so every cohort gets a stable build and a named owner. Design, support, and billing sign off before the next gate opens.'
      )
    ),
    li(
      'ov-li1',
      'Oct 14, design freeze:',
      ' onboarding flows and pricing page copy are locked. Owner: Priya Shah.'
    ),
    li(
      'ov-li2',
      'Oct 28, private beta:',
      ' 40 design partners move to the new workspace, with daily feedback triage. Owner: Jonas Weber.'
    ),
    li(
      'ov-li3',
      'Nov 12, GA rollout:',
      ' 10% of accounts on day one, then everyone within a week if error rates stay flat. Owner: Maya Lin.'
    ),
    h('ov-h-enable', '2. Customer enablement'),
    p(
      'ov-enable',
      text(
        'Support gets the migration guide and three updated playbooks two weeks before GA. Existing customers move to the new plans at their next renewal, and nobody is billed twice during the cutover.'
      )
    ),
    h('ov-h-board', '3. Confidential board note'),
    p(
      'ov-board',
      text(
        'Internal only: the Series B lead offered a $420M pre-money valuation, contingent on 12,000 paid seats by GA. Do not share outside the leadership team.'
      )
    ),
  ],
  restricted: [
    h('res-h1', 'Board Pricing & Deal Desk', 1),
    p(
      'res-meta',
      text(
        'Approved:\u00A0Sep\u00A030 · Policy:\u00A0Q4\u00A0Enterprise · Internal'
      )
    ),
    h('res-h-rules', '1. Deal desk guardrails'),
    p(
      'res-p1',
      text(
        'Deal desk applies these rules to every enterprise quote this quarter.'
      )
    ),
    li(
      'res-li1',
      'Seat floor:',
      ' $38 per user per month on annual contracts. Going lower needs CFO approval.'
    ),
    li(
      'res-li2',
      'Partner rebates:',
      ' 10% for Registered, 15% for Select, and 22% for Premier partners.'
    ),
    li(
      'res-li3',
      'Renewals:',
      ' increases above 8% need VP Sales sign-off. Multi-year deals lock the price for 24 months.'
    ),
  ],
};

const projectTab = (tab: TabKey, external: boolean) =>
  TAB_CONTENT[tab].filter(
    (node) =>
      !external || !INTERNAL_ONLY_IDS.has((node as { id?: string }).id ?? '')
  );

export default function DocAudioDemo() {
  const [activeTab, setActiveTab] = React.useState<TabKey>('overview');
  const [externalAudience, setExternalAudience] = React.useState(false);
  const [cloudSafeLocalOnly, setCloudSafeLocalOnly] = React.useState(false);

  const editor = useCreateEditor({
    initialValue: projectTab('overview', false),
    plugins: [...BasicBlocksKit, ...BasicMarksKit, ...ListKit, ...DocAudioKit],
  });

  const visibleTabs = externalAudience
    ? TAB_OPTIONS.filter((tab) => tab.id !== 'restricted')
    : TAB_OPTIONS;

  const showTab = (tab: TabKey, external: boolean) => {
    setActiveTab(tab);
    editor.update((tx) => {
      rootsReplace(tx, undefined, projectTab(tab, external));
    });
  };

  const switchTab = (tab: TabKey) => {
    if (externalAudience && tab === 'restricted') return;
    showTab(tab, externalAudience);
  };

  const setAudience = (external: boolean) => {
    setExternalAudience(external);
    showTab(
      external && activeTab === 'restricted' ? 'overview' : activeTab,
      external
    );
  };

  const policyLabel = [
    externalAudience ? 'Redacted' : null,
    cloudSafeLocalOnly ? 'Local' : null,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <EditorRoot editor={editor}>
      <div
        className="flex h-full min-h-[540px] flex-col bg-background"
        data-audience={externalAudience ? 'external' : 'internal'}
        data-slot="doc-audio-demo"
      >
        <header className="flex shrink-0 flex-col border-b border-border md:h-11 md:flex-row md:items-stretch md:justify-between md:gap-4 md:px-3">
          <nav
            aria-label="Document tabs"
            className="flex h-10 shrink-0 [scrollbar-width:none] flex-nowrap items-stretch overflow-x-auto px-2 md:h-auto md:px-0"
          >
            {visibleTabs.map((tab) => {
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  aria-pressed={active}
                  className="relative inline-flex shrink-0 cursor-pointer items-center gap-1.5 px-2 text-[13px] font-medium whitespace-nowrap text-muted-foreground transition-colors outline-none after:absolute after:inset-x-2 after:bottom-0 after:h-0.5 after:origin-center after:scale-x-0 after:rounded-full after:bg-foreground after:transition-transform after:duration-200 after:ease-[cubic-bezier(0.23,1,0.32,1)] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset data-[state=active]:text-foreground data-[state=active]:after:scale-x-100 sm:px-2.5 sm:text-sm sm:after:inset-x-2.5"
                  data-slot={`doc-audio-tab-${tab.id}`}
                  data-state={active ? 'active' : 'inactive'}
                  type="button"
                  onClick={() => switchTab(tab.id)}
                >
                  {tab.label}
                  {tab.id === 'restricted' ? (
                    <LockIcon
                      aria-label="Restricted"
                      className="size-3.5 text-muted-foreground"
                    />
                  ) : null}
                </button>
              );
            })}
          </nav>

          <div
            className="flex h-11 shrink-0 flex-nowrap items-center gap-1 overflow-x-auto border-t border-border px-2 md:h-auto md:overflow-visible md:border-t-0 md:px-0"
            data-slot="doc-audio-toolbar"
          >
            <DocAudioPlayer
              cloudSafePrivate={cloudSafeLocalOnly}
              resetKey={externalAudience ? 'external' : 'internal'}
              targetTabId={activeTab}
              onSelectTab={(tabId) => {
                const tab = TAB_OPTIONS.find((option) => option.id === tabId);
                if (tab) switchTab(tab.id);
              }}
            />
            <div className="ms-auto flex shrink-0 items-center gap-1">
              <span aria-hidden="true" className="mx-1 h-4 w-px bg-border" />
              <VoiceTypingBar />
              <Popover>
                <PopoverTrigger
                  aria-label={
                    policyLabel
                      ? `Audio and privacy settings (${policyLabel})`
                      : 'Audio and privacy settings'
                  }
                  className="relative size-8 px-0"
                  data-active={policyLabel ? 'true' : 'false'}
                  title={
                    policyLabel
                      ? `Audio and privacy (${policyLabel})`
                      : 'Audio and privacy'
                  }
                  render={
                    <Button
                      data-slot="doc-audio-settings-trigger"
                      size="sm"
                      variant={policyLabel ? 'secondary' : 'ghost'}
                    />
                  }
                >
                  <ShieldCheckIcon className="size-4" />
                  {policyLabel ? (
                    <span
                      aria-hidden="true"
                      className="absolute top-1.5 right-1.5 size-1.5 rounded-full bg-emerald-600"
                    />
                  ) : null}
                </PopoverTrigger>
                <PopoverContent align="end" className="w-80 p-1.5">
                  <p className="px-2 pt-1.5 pb-1 text-xs font-medium text-muted-foreground">
                    Audio and privacy
                  </p>
                  <label
                    className="flex cursor-pointer items-start gap-3 rounded-md p-2 transition-colors hover:bg-accent/60"
                    htmlFor="doc-audio-audience-switch"
                  >
                    <span className="flex-1 space-y-0.5">
                      <span className="block text-sm font-medium">
                        Preview as external reader
                      </span>
                      <span className="block min-h-8 text-xs text-muted-foreground">
                        {externalAudience
                          ? 'Hiding internal notes and the Pricing tab from view and audio.'
                          : 'Showing internal notes and the Pricing tab. Turn on to redact.'}
                      </span>
                    </span>
                    <Switch
                      aria-label="Preview as external reader"
                      checked={externalAudience}
                      className="mt-0.5"
                      data-slot="doc-audio-audience-toggle"
                      id="doc-audio-audience-switch"
                      onCheckedChange={(checked) => setAudience(checked)}
                    />
                  </label>
                  <label
                    className="flex cursor-pointer items-start gap-3 rounded-md p-2 transition-colors hover:bg-accent/60"
                    htmlFor="doc-audio-cloudsafe-switch"
                  >
                    <span className="flex-1 space-y-0.5">
                      <span className="block text-sm font-medium">
                        CloudSafe local voices only
                      </span>
                      <span className="block min-h-8 text-xs text-muted-foreground">
                        {cloudSafeLocalOnly
                          ? 'Only on-device browser voices run; cloud synthesis is blocked.'
                          : 'Any available browser voice can read this document aloud.'}
                      </span>
                    </span>
                    <Switch
                      aria-label="CloudSafe local voices only"
                      checked={cloudSafeLocalOnly}
                      className="mt-0.5"
                      data-slot="doc-audio-cloudsafe-toggle"
                      id="doc-audio-cloudsafe-switch"
                      onCheckedChange={(checked) =>
                        setCloudSafeLocalOnly(checked)
                      }
                    />
                  </label>
                </PopoverContent>
              </Popover>
            </div>
          </div>
        </header>

        <EditorContainer className="flex-1 overflow-y-auto">
          <Editor
            className="mx-auto min-h-[420px] max-w-3xl px-5 pt-6 pb-16 sm:px-10 sm:pt-10 [&_h1]:mt-0 [&_h1]:text-balance [&_p:has([data-slot=audio-button])]:mt-2.5 [&_p:has([data-slot=audio-button])]:mb-6 [&_p:has([data-slot=audio-button])+h2]:mt-0"
            placeholder="Dictate with Voice or press Listen to hear this tab..."
            variant="fullWidth"
          />
        </EditorContainer>
      </div>
    </EditorRoot>
  );
}
