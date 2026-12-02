'use client';

import { Code2Icon, LockIcon } from 'lucide-react';
import type { EditorDocumentValue } from 'platejs';
import { EditorRoot, useCreateEditor } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { LinkKit } from '@/registry/components/editor/link';
import {
  type SmartChipCatalogItem,
  createSmartChipStore,
  SmartChipCombobox,
  SmartChipElement,
  SmartChipPlugin,
  SmartChipProvider,
  SmartChipToolbarButton,
} from '@/registry/components/editor/smart-chip';
import {
  type SmartChipFieldName,
  type SmartChipProviderId,
  type SmartChipResolution,
  type SmartChipResolvedData,
  collapseInaccessibleResolution,
  parseSmartChipUrl,
  projectSmartChipFields,
} from '@/registry/components/editor/smart-chip-engine';
import { SmartChipRules } from '@/registry/components/editor/smart-chip-plugin';

type DemoViewerId = 'eng-lead' | 'external-guest' | 'sales-ae';

const DEMO_VIEWERS: ReadonlyArray<
  Readonly<{
    allowedFields: Readonly<
      Record<SmartChipProviderId, readonly SmartChipFieldName[]>
    >;
    connectedProviders: ReadonlySet<SmartChipProviderId>;
    id: DemoViewerId;
    label: string;
  }>
> = [
  {
    allowedFields: {
      github: ['title', 'status', 'assignee', 'ci', 'updatedAt'],
      hubspot: ['title', 'status', 'stage'],
      linear: ['title', 'status', 'assignee', 'priority', 'updatedAt'],
    },
    connectedProviders: new Set(['github', 'linear', 'hubspot']),
    id: 'eng-lead',
    label: 'Engineering Lead',
  },
  {
    allowedFields: {
      github: ['status'],
      hubspot: ['title', 'status', 'stage', 'amount', 'owner', 'updatedAt'],
      linear: ['title', 'status', 'priority'],
    },
    connectedProviders: new Set(['linear', 'hubspot']),
    id: 'sales-ae',
    label: 'Sales AE',
  },
  {
    allowedFields: {
      github: [],
      hubspot: [],
      linear: [],
    },
    connectedProviders: new Set(),
    id: 'external-guest',
    label: 'External Guest',
  },
];

const DEMO_RECORDS: Readonly<Record<string, SmartChipResolvedData>> = {
  'https://app.hubspot.com/contacts/482190/record/0-3/9042': {
    amount: '$240,000 ARR',
    owner: 'Elena Morales',
    stage: 'Legal Review',
    status: { label: 'Negotiation', tone: 'in_progress' },
    title: 'Northstar Financial — Enterprise Renewal',
    updatedAt: '12m ago',
  },
  'https://github.com/acme/checkout/pull/412': {
    assignee: { name: 'Maya Chen' },
    ci: { label: '14/14 checks passing', state: 'passing' },
    status: { label: 'Merged', tone: 'merged' },
    title: 'Add idempotency key validation to webhook handler',
    updatedAt: '8m ago',
  },
  'https://github.com/acme/checkout/issues/438': {
    assignee: { name: 'Devon Park' },
    ci: { label: '1 check failing', state: 'failing' },
    status: { label: 'Open', tone: 'open' },
    title: 'Retry queue spikes during regional failover',
    updatedAt: '34m ago',
  },
  'https://linear.app/acme/issue/ENG-142': {
    assignee: { name: 'Samir Patel' },
    priority: 'High',
    status: { label: 'In Progress', tone: 'in_progress' },
    title: 'Enforce per-viewer token isolation on unfurl proxy',
    updatedAt: '4m ago',
  },
};

const DEMO_CATALOG: readonly SmartChipCatalogItem[] = [
  {
    description: 'GitHub PR #412',
    label: 'acme/checkout#412',
    provider: 'github',
    url: 'https://github.com/acme/checkout/pull/412',
  },
  {
    description: 'GitHub Issue #438',
    label: 'acme/checkout#438',
    provider: 'github',
    url: 'https://github.com/acme/checkout/issues/438',
  },
  {
    description: 'Linear Issue',
    label: 'ENG-142',
    provider: 'linear',
    url: 'https://linear.app/acme/issue/ENG-142',
  },
  {
    description: 'HubSpot Deal',
    label: 'HubSpot Deal #9042',
    provider: 'hubspot',
    url: 'https://app.hubspot.com/contacts/482190/record/0-3/9042',
  },
];

const INITIAL_VALUE: EditorDocumentValue = {
  children: [
    {
      children: [{ text: 'Q4 Release Readiness' }],
      level: 2,
      type: 'heading',
    },
    {
      children: [
        { text: 'Webhook hardening shipped in ' },
        {
          children: [{ text: '' }],
          type: 'smartChip',
          url: 'https://github.com/acme/checkout/pull/412',
        },
        { text: ' while proxy isolation is tracked under ' },
        {
          children: [{ text: '' }],
          type: 'smartChip',
          url: 'https://linear.app/acme/issue/ENG-142',
        },
        { text: ' ahead of closing ' },
        {
          children: [{ text: '' }],
          type: 'smartChip',
          url: 'https://app.hubspot.com/contacts/482190/record/0-3/9042',
        },
        { text: '.' },
      ],
      type: 'paragraph',
    },
    {
      children: [
        {
          text: 'Paste any GitHub PR, Linear issue, or HubSpot deal URL or type @ to insert a live chip. Press Undo once to revert a pasted chip to a plain link.',
        },
      ],
      type: 'paragraph',
    },
  ],
};

function resolveForViewer(
  viewerId: DemoViewerId,
  urls: readonly string[],
  appearance: 'card' | 'inline'
): Readonly<Record<string, SmartChipResolution>> {
  const viewer =
    DEMO_VIEWERS.find((entry) => entry.id === viewerId) ?? DEMO_VIEWERS[0];
  const output: Record<string, SmartChipResolution> = {};

  for (const url of urls) {
    const parsed = parseSmartChipUrl(url);
    if (!parsed) {
      output[url] = collapseInaccessibleResolution('not_found');
      continue;
    }

    if (!viewer.connectedProviders.has(parsed.provider)) {
      output[url] = {
        provider: parsed.provider,
        status: 'unauthorized',
      };
      continue;
    }

    const rawRecord = DEMO_RECORDS[parsed.canonicalUrl];
    const allowedFields = viewer.allowedFields[parsed.provider];
    if (!rawRecord || allowedFields.length === 0) {
      output[url] = collapseInaccessibleResolution('forbidden');
      continue;
    }

    output[url] = {
      appearance,
      data: projectSmartChipFields(rawRecord, allowedFields),
      fetchedAt: Date.now(),
      kind: parsed.kind,
      provider: parsed.provider,
      resourceId: parsed.resourceId,
      status: 'resolved',
    };
  }

  return output;
}

export default function SmartChipDemo() {
  const [viewerId, setViewerId] = React.useState<DemoViewerId>('eng-lead');

  const [store] = React.useState(() =>
    createSmartChipStore({
      batchWindowMs: 0,
      resolveBatch: ({ appearance, urls, viewerKey }) =>
        Promise.resolve(
          resolveForViewer(viewerKey as DemoViewerId, urls, appearance)
        ),
      viewerKey: 'eng-lead',
    })
  );

  const handleViewerChange = (nextViewer: DemoViewerId) => {
    setViewerId(nextViewer);
    store.setViewerKey(nextViewer);
  };

  const plugins = React.useMemo(
    () => [
      ...BasicBlocksKit,
      ...BasicMarksKit,
      ...LinkKit,
      SmartChipPlugin.configure({
        component: SmartChipElement,
        inputRules: [SmartChipRules.paste()],
        slots: {
          afterEditable: (slotProps) => (
            <SmartChipCombobox {...slotProps} items={DEMO_CATALOG} />
          ),
        },
      }),
    ],
    []
  );

  const editor = useCreateEditor({
    initialValue: INITIAL_VALUE,
    plugins,
  });

  const [jsonOpen, setJsonOpen] = React.useState(false);

  return (
    <SmartChipProvider
      onConnectProvider={() => handleViewerChange('eng-lead')}
      store={store}
    >
      <EditorRoot editor={editor}>
        <div className="mx-auto flex w-full max-w-4xl flex-col gap-3 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground">
                <LockIcon className="size-3.5" />
                Viewer:
              </span>
              {DEMO_VIEWERS.map((viewer) => (
                <Button
                  key={viewer.id}
                  onClick={() => handleViewerChange(viewer.id)}
                  size="xs"
                  type="button"
                  variant={viewerId === viewer.id ? 'default' : 'ghost'}
                >
                  {viewer.label}
                </Button>
              ))}
            </div>

            <div className="flex items-center gap-1.5">
              <SmartChipToolbarButton />
              <Popover onOpenChange={setJsonOpen} open={jsonOpen}>
                <PopoverTrigger asChild>
                  <Button size="xs" type="button" variant="outline">
                    <Code2Icon className="mr-1 size-3.5" />
                    Document JSON
                  </Button>
                </PopoverTrigger>
                <PopoverContent align="end" className="w-[420px] p-3">
                  <p className="mb-2 text-xs text-muted-foreground">
                    Stored nodes hold only canonical URLs. Live titles, CI
                    badges, and ARR amounts stay out-of-band per viewer.
                  </p>
                  <pre className="max-h-64 overflow-auto rounded bg-muted p-2 font-mono text-xs leading-relaxed">
                    {JSON.stringify(editor.read.value(), null, 2)}
                  </pre>
                </PopoverContent>
              </Popover>
            </div>
          </div>

          <EditorContainer>
            <EditorFrame>
              <Editor placeholder="Paste a GitHub PR, Linear issue, or HubSpot deal URL, or type @..." />
            </EditorFrame>
          </EditorContainer>
        </div>
      </EditorRoot>
    </SmartChipProvider>
  );
}
