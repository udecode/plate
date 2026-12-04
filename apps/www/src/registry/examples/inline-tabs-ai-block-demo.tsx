'use client';

import { FileTextIcon, ShieldCheckIcon } from 'lucide-react';
import { EditorRoot, useCreateEditor } from 'platejs/react';
import * as React from 'react';

import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import {
  type AiBlockRefreshHandler,
  AiBlockRefreshProvider,
  AIBlockKit,
} from '@/registry/components/editor/ai-block';
import { BasicNodesKit } from '@/registry/components/editor/basic-nodes';
import { DetailsKit } from '@/registry/components/editor/details';
import { Editor, EditorContainer } from '@/registry/components/editor/editor';
import { InlineTabsKit } from '@/registry/components/editor/inline-tabs';
import { MarkdownKit } from '@/registry/components/editor/markdown';
import { PageAiMenu } from '@/registry/components/editor/page-ai-menu';
import { SlashKit } from '@/registry/components/editor/slash';
import { SuggestionKit } from '@/registry/components/editor/suggestion';
import { SuggestionReviewBar } from '@/registry/components/editor/suggestion-review-bar';
import { UserDirectoryProvider } from '@/registry/components/editor/user-directory';
import {
  inlineTabsAiBlockValue,
  LAUNCH_SPEC_TITLE,
} from '@/registry/examples/values/inline-tabs-ai-block-value';

const OWNER_ID = 'maya';

const USERS = {
  'agent:ai-block': { id: 'agent:ai-block', name: 'AI block' },
  [OWNER_ID]: { id: OWNER_ID, name: 'Maya Chen' },
};

const PLUGINS = [
  ...BasicNodesKit,
  ...DetailsKit,
  ...InlineTabsKit,
  ...AIBlockKit,
  ...SuggestionKit,
  ...MarkdownKit,
  ...SlashKit,
];

// Stands in for your model route; each refresh returns a sharper digest.
const RISK_DIGESTS = [
  [
    'Find must open hidden tabs, or matches inside them look missing.',
    'On phones, a 12-tab strip needs horizontal scroll to keep Add tab reachable.',
    'Flattening pasted tab groups can drop an imported wiki’s outer grouping.',
  ],
  [
    'Canary rolls back if p95 input latency passes 120 ms in week 2.',
    'Search and review must open the tab that holds each match.',
    'Nested tab groups flatten on paste; warn importers before GA.',
  ],
];

export default function InlineTabsAiBlockDemo() {
  const [privatePage, setPrivatePage] = React.useState(false);
  const refreshCount = React.useRef(0);
  const editor = useCreateEditor({
    initialValue: inlineTabsAiBlockValue,
    plugins: PLUGINS,
    userId: OWNER_ID,
  });
  const docMeta = privatePage ? { private: true } : null;

  const onRefresh: AiBlockRefreshHandler = async ({ signal }) => {
    await new Promise((resolve) => {
      setTimeout(resolve, 450);
    });
    if (signal?.aborted) return [];

    const digest = RISK_DIGESTS[refreshCount.current % RISK_DIGESTS.length];

    refreshCount.current += 1;

    return digest ?? [];
  };

  return (
    <UserDirectoryProvider initialUsers={USERS}>
      <EditorRoot editor={editor}>
        <AiBlockRefreshProvider docMeta={docMeta} onRefresh={onRefresh}>
          <div
            className="flex h-full min-h-[640px] flex-col bg-background"
            data-slot="inline-tabs-ai-block-demo"
          >
            <header className="flex h-12 shrink-0 items-center gap-2 border-b px-3">
              <FileTextIcon className="size-4 shrink-0 text-muted-foreground" />
              <span className="hidden text-sm text-muted-foreground sm:inline">
                Northwind / Specs /
              </span>
              <span className="truncate text-sm font-medium">
                {LAUNCH_SPEC_TITLE}
              </span>
              <div className="ms-auto flex items-center gap-2">
                <div className="flex items-center gap-1.5">
                  <Switch
                    aria-describedby="cloudsafe-hint"
                    checked={privatePage}
                    data-slot="page-ai-cloudsafe-toggle"
                    id="cloudsafe-toggle"
                    onCheckedChange={setPrivatePage}
                  />
                  <Label
                    className="flex items-center gap-1 text-xs font-normal text-muted-foreground"
                    htmlFor="cloudsafe-toggle"
                  >
                    <ShieldCheckIcon className="size-3.5" />
                    <span className="hidden md:inline">CloudSafe private</span>
                  </Label>
                  <span className="sr-only" id="cloudsafe-hint">
                    Private pages keep AI refresh and AI sharing off.
                  </span>
                </div>
                <PageAiMenu
                  docMeta={docMeta}
                  pageTitle={LAUNCH_SPEC_TITLE}
                  pageUrl="https://platejs.org/blocks/inline-tabs-ai-block-demo"
                />
              </div>
            </header>
            <SuggestionReviewBar />
            <EditorContainer className="flex-1 bg-background">
              <Editor
                aria-label={LAUNCH_SPEC_TITLE}
                className="mx-auto max-w-3xl px-6 pt-8 pb-24 text-[16px] leading-[1.7] sm:px-12"
                variant="none"
              />
            </EditorContainer>
          </div>
        </AiBlockRefreshProvider>
      </EditorRoot>
    </UserDirectoryProvider>
  );
}
