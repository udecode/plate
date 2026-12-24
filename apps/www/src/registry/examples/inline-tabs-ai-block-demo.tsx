'use client';

import { FileTextIcon, ShieldCheckIcon } from 'lucide-react';
import { valueGet } from 'platejs';
import { useAuthoredGroups } from 'platejs/authored/react';
import { detailsSetOpen } from 'platejs/details';
import { EditorRoot, useCreateEditor, useEditor } from 'platejs/react';
import * as React from 'react';

import { Switch } from '@/components/ui/switch';
import {
  type AiBlockRefreshHandler,
  AiBlockRefreshProvider,
  AIBlockKit,
} from '@/registry/components/editor/ai-block';
import { BasicNodesKit } from '@/registry/components/editor/basic-nodes';
import { DetailsKit } from '@/registry/components/editor/details';
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
} from '@/registry/components/editor/dropdown-menu';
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
} from './values/inline-tabs-ai-block-value';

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

const INITIAL_STATUS_BY_BLOCK_ID = {
  'aib-launch-risks': 'Updated yesterday',
} as const;

// Stands in for your model route; each refresh pulls the latest Rollout tab changes.
const RISK_DIGESTS = [
  [
    'EU VAT rounding now fails only on carts with three or more currencies.',
    'Partial refunds past 90 days fail on the legacy ledger and require manual support.',
    'Webhook retries drop custom metadata when payloads exceed 64 KB.',
  ],
  [
    'EU VAT rounding now fails only on carts with three or more currencies.',
    'Partial refunds past 90 days fail on the legacy ledger until the v2 migration completes.',
    'Webhook retries drop custom metadata when payloads exceed 64 KB.',
  ],
];

// Single AI-block updates review inline inside the block; mount the global bar only for 2+ changes.
function MultiChangeReviewBar() {
  const groups = useAuthoredGroups();

  if (groups.length < 2) return null;

  return <SuggestionReviewBar compact />;
}

function OpenFirstDetails() {
  const editor = useEditor();

  React.useLayoutEffect(() => {
    const detailsIndex = valueGet(editor).children.findIndex(
      (node) => 'type' in node && node.type === 'details'
    );

    if (detailsIndex === -1) return;

    const detailsKey = editor.key([detailsIndex]);

    if (detailsKey !== undefined) {
      detailsSetOpen(editor, detailsKey, true);
    }
  }, [editor]);

  return null;
}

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
        <OpenFirstDetails />
        <AiBlockRefreshProvider
          docMeta={docMeta}
          initialStatusByBlockId={INITIAL_STATUS_BY_BLOCK_ID}
          onRefresh={onRefresh}
        >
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
              <div className="ms-auto flex shrink-0 items-center gap-2">
                {privatePage ? (
                  <span
                    className="hidden h-6 items-center gap-1 rounded-full border border-amber-500/30 bg-amber-500/12 px-2 text-xs font-medium text-amber-800 sm:inline-flex dark:text-amber-300"
                    data-slot="page-ai-blocked-badge"
                  >
                    <ShieldCheckIcon className="size-3.5" />
                    <span>AI blocked</span>
                  </span>
                ) : null}
                <PageAiMenu
                  docMeta={docMeta}
                  menuFooter={
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        className="justify-between gap-2"
                        data-slot="page-ai-cloudsafe-toggle"
                        onSelect={(event) => {
                          event.preventDefault();
                          setPrivatePage((prev) => !prev);
                        }}
                      >
                        <span className="flex items-center gap-2">
                          <ShieldCheckIcon className="size-4 text-muted-foreground" />
                          Block AI on this page
                        </span>
                        <Switch
                          aria-label="Block AI on this page"
                          checked={privatePage}
                          className="pointer-events-none"
                          tabIndex={-1}
                        />
                      </DropdownMenuItem>
                    </>
                  }
                  pageTitle={LAUNCH_SPEC_TITLE}
                  pageUrl="https://platejs.org/blocks/inline-tabs-ai-block-demo"
                />
              </div>
            </header>
            <MultiChangeReviewBar />
            <EditorContainer className="flex-1 bg-background">
              <Editor
                aria-label={LAUNCH_SPEC_TITLE}
                className="mx-auto max-w-3xl px-6 pt-6 pb-24 text-[16px] leading-[1.7] sm:px-12 [&_.editor-details]:mt-9! [&_.editor-details]:mb-1! [&_[data-editor-node=element]:first-child]:mt-0 [&_[data-slot=inline-tabs]]:mt-5!"
                variant="none"
              />
            </EditorContainer>
          </div>
        </AiBlockRefreshProvider>
      </EditorRoot>
    </UserDirectoryProvider>
  );
}
