import type { Value } from 'platejs';

const p = (text: string) => ({ children: [{ text }], type: 'paragraph' });

const toggleHeading = (level: 2 | 3 | 4, title: string, body: string[]) => ({
  children: [
    { children: [{ text: title }], level, type: 'summary' },
    ...body.map(p),
  ],
  type: 'details',
});

const tab = (title: string, body: string[]) => ({
  children: body.map(p),
  title,
  type: 'inline_tab_item',
});

export const LAUNCH_SPEC_TITLE = 'Inline Tabs launch spec';

export const inlineTabsAiBlockValue: Value = [
  { children: [{ text: LAUNCH_SPEC_TITLE }], level: 1, type: 'heading' },
  p(
    'Owner: Maya Chen · Target: March 18 · Status: in review. Tabs let one page hold the overview, the API and the rollout plan without three separate docs.'
  ),
  {
    children: [
      tab('Overview', [
        'Writers asked for a way to keep alternatives side by side: the API in one tab, the rollout in another, the summary up front.',
        'Each reader picks their own tab. Switching tabs never edits the page, so two people can read different tabs at once.',
      ]),
      tab('API Spec', [
        'POST /v1/pages/:id/tabs creates a tab group with up to 12 tabs.',
        'PATCH /v1/tabs/:tabId renames or reorders a tab. Deleting the last tab keeps its content on the page.',
      ]),
      tab('Rollout', [
        'Week 1: internal dogfood on the Docs team, behind the tabs flag.',
        'Week 2: 5% canary. Roll back if p95 editor input latency rises above 120 ms.',
        'Week 3: general availability with the Markdown and HTML exporters.',
      ]),
    ],
    type: 'inline_tab_group',
  },
  { children: [{ text: 'Rollout risks' }], level: 2, type: 'heading' },
  p(
    'Search inside hidden tabs must still find matches; Find opens the tab that holds each hit.'
  ),
  p(
    'Large tab groups on mobile need horizontal scroll so the add button stays reachable.'
  ),
  p(
    'Pasted tab groups inside other tabs are flattened, so imported wikis can lose their outer grouping.'
  ),
  {
    blockId: 'aib-launch-risks',
    children: [
      p('Press Refresh to summarize the open rollout risks from this page.'),
    ],
    contextScope: 'page',
    prompt: 'Summarize the open rollout risks in 3 short points.',
    type: 'ai_block',
  },
  toggleHeading(2, 'Decisions', [
    'Active tab state stays per reader and never syncs.',
    'Tabs cap at 12 so the strip stays scannable.',
  ]),
  toggleHeading(3, 'Open questions', [
    'Should a tab group remember the last tab a reader opened across visits?',
  ]),
  toggleHeading(4, 'Changelog notes', [
    'Ships with Toggle heading 1 to 4 in the slash menu.',
  ]),
  p(''),
];
