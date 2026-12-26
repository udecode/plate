'use client';

import { PlugIcon } from 'lucide-react';
import type { Descendant, EditorDocumentValue } from 'platejs';
import { provide, slotFacet } from 'platejs';
import {
  type SmartChipAppearance,
  type SmartChipProviderId,
  type SmartChipResolution,
  type SmartChipResolvedData,
  collapseInaccessibleResolution,
  parseSmartChipUrl,
  projectSmartChipFields,
  SMART_CHIP_ALL_FIELDS,
} from 'platejs/labs/smart-chip';
import { EditorRoot, useCreateEditor, nodeView } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { LinkKit } from '@/registry/components/editor/link';
import {
  createSmartChipStore,
  SmartChipCombobox,
  SmartChipElement,
  SmartChipPlugin,
  SmartChipProvider,
  SmartChipToolbarButton,
} from '@/registry/components/editor/smart-chip';
import { SmartChipRules } from '@/registry/components/editor/smart-chip-plugin';

const VIEWERS = [
  {
    hidden: new Set(['assignee', 'ci']),
    id: 'Sales',
    providers: ['linear', 'hubspot', 'salesforce'],
  },
  {
    hidden: new Set(['amount']),
    id: 'Engineering',
    providers: ['github', 'linear', 'hubspot', 'salesforce'],
  },
  { hidden: new Set(SMART_CHIP_ALL_FIELDS), id: 'Guest', providers: [] },
] as const;

type Access = { id: string; providers: readonly SmartChipProviderId[] };

const PR = 'https://github.com/acme/checkout/pull/412';
const LINEAR = 'https://linear.app/acme/issue/ENG-142';
const DEAL = 'https://app.hubspot.com/contacts/482190/record/0-3/9042';
const OPPORTUNITY =
  'https://acme.my.salesforce.com/lightning/r/Opportunity/006Dn000008XyZ1IAK/view';
const ADVANCE = {
  action: 'update_stage',
  label: 'Advance to Closed Won',
  payload: { stage: 'Closed Won' },
} as const;

const RECORDS = {
  [DEAL]: {
    amount: '$240k ARR',
    owner: 'Elena Morales',
    status: { label: 'Negotiation', tone: 'in_progress' },
    title: 'Meridian Renewal',
  },
  [LINEAR]: {
    assignee: { name: 'Samir Patel' },
    status: { label: 'In Progress', tone: 'in_progress' },
    title: 'Per-viewer OAuth token proxy',
  },
  [OPPORTUNITY]: {
    amount: '$480,000 ARR',
    owner: 'Jordan Blake',
    stage: 'Negotiation',
    status: { label: 'Negotiation', tone: 'in_progress' },
    title: 'Northstar Payments Expansion',
    updatedAt: '6m ago',
  },
  [PR]: {
    assignee: { name: 'Maya Chen' },
    ci: { label: '14/14 checks passing', state: 'passing' },
    status: { label: 'Merged', tone: 'merged' },
    title: 'Webhook idempotency checks',
  },
} as const;

// Each writer receives only the viewer's projected fields, so it cannot leak a hidden one.
const SUMMARIES: Record<string, (data: SmartChipResolvedData) => string> = {
  [DEAL]: ({ amount, owner }) =>
    `${owner} is negotiating the first Checkout v3 account, so closing ${amount ?? 'it'} proves the launch.`,
  [LINEAR]: ({ assignee }) =>
    `Security review is the last engineering gate before November 18${assignee ? `, and ${assignee.name} owns the fixes` : ''}.`,
  [OPPORTUNITY]: ({ amount, owner, stage }) =>
    stage === ADVANCE.payload.stage
      ? `The expansion is signed, so ${owner} can start Northstar onboarding for November 18.`
      : `Legal sign-off is the last step before ${owner} can close ${amount ?? 'the expansion'}.`,
  [PR]: ({ assignee }) =>
    `${assignee ? `${assignee.name}'s fix` : 'The fix'} has shipped, so webhooks no longer block the November 18 launch.`,
};

const CATALOG = [PR, LINEAR, DEAL, OPPORTUNITY].flatMap((url) => {
  const parsed = parseSmartChipUrl(url);
  return parsed
    ? [{ label: parsed.fallbackLabel, provider: parsed.provider, url }]
    : [];
});

const keyOf = (access: Access) => `${access.id}:${access.providers.join(',')}`;
const wait = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

const chip = (url: string, appearance?: SmartChipAppearance) => ({
  ...(appearance ? { appearance } : {}),
  children: [{ text: '' }],
  type: 'smartChip',
  url,
});

const p = (...parts: Array<Descendant | string>) => ({
  children: parts.map((part) =>
    typeof part === 'string' ? { text: part } : part
  ),
  type: 'paragraph',
});

const BRIEF: EditorDocumentValue = {
  children: [
    { ...p('Q4 Checkout Launch'), level: 1, type: 'heading' },
    p('Checkout v3 opens to enterprise accounts on November 18.'),
    p(chip(PR), ' shipped, and ', chip(LINEAR), ' enters security review.'),
    p(chip(DEAL), ' moves first. Sales closes the expansion once legal signs:'),
    p(chip(OPPORTUNITY, 'embed')),
  ],
};

// Stands in for the connector backend: per-viewer projection, ACL, If-Match.
function createWorkspace(): Omit<
  React.ComponentProps<typeof SmartChipProvider>,
  'children'
> {
  const live = new Map<string, { data: SmartChipResolvedData; etag: string }>(
    Object.entries(RECORDS).map(([url, data]) => [url, { data, etag: 'v1' }])
  );
  const resolve = (key: string, url: string): SmartChipResolution => {
    const viewer = VIEWERS.find((v) => key.startsWith(v.id)) ?? VIEWERS[2];
    const parsed = parseSmartChipUrl(url);
    const record = parsed && live.get(parsed.canonicalUrl);
    if (!parsed || !record) return collapseInaccessibleResolution('not_found');
    if (!key.includes(parsed.provider)) {
      return { provider: parsed.provider, status: 'unauthorized' };
    }
    const fields = SMART_CHIP_ALL_FIELDS.filter((f) => !viewer.hidden.has(f));
    if (fields.length === 0) return collapseInaccessibleResolution('forbidden');

    return {
      appearance: 'card',
      data: projectSmartChipFields(record.data, fields),
      etag: record.etag,
      fetchedAt: Date.now(),
      kind: parsed.kind,
      provider: parsed.provider,
      resourceId: parsed.resourceId,
      status: 'resolved',
    };
  };
  const store = createSmartChipStore({
    batchWindowMs: 0,
    resolveBatch: ({ urls, viewerKey }) =>
      Promise.resolve(
        Object.fromEntries(urls.map((url) => [url, resolve(viewerKey, url)]))
      ),
    viewerKey: keyOf(VIEWERS[0]),
  });
  const canAdvance = () => store.getViewerKey().startsWith('Sales:');

  return {
    getAvailableActions: ({ resolution }) =>
      resolution.status === 'resolved' &&
      resolution.provider === 'salesforce' &&
      resolution.data.stage !== ADVANCE.payload.stage
        ? [
            canAdvance()
              ? ADVANCE
              : {
                  ...ADVANCE,
                  disabledReason: 'Only Sales can advance this deal',
                },
          ]
        : [],
    onExecuteAction: async ({ action, idempotencyKey, ifMatch, url }) => {
      await wait(500);
      const parsed = parseSmartChipUrl(url);
      const record = live.get(url);
      if (!parsed || !record || !canAdvance()) return { status: 'forbidden' };
      if (ifMatch !== record.etag) {
        return { currentEtag: record.etag, status: 'conflict' };
      }
      const { stage } = ADVANCE.payload;
      const etag = `v${Number(record.etag.slice(1)) + 1}`;
      live.set(url, {
        data: {
          ...record.data,
          stage,
          status: { label: stage, tone: 'done' },
          updatedAt: 'Just now',
        },
        etag,
      });
      return {
        action,
        auditReceipt: `psc1.${idempotencyKey.replaceAll('-', '').slice(0, 20)}`,
        etag,
        provider: parsed.provider,
        resolution: resolve(store.getViewerKey(), url),
        resourceId: parsed.resourceId,
        status: 'applied',
      };
    },
    onRequestSummary: async (url) => {
      await wait(400);
      const resolution = resolve(store.getViewerKey(), url);
      if (resolution.status === 'unauthorized') return resolution;
      if (resolution.status !== 'resolved') return { status: 'unavailable' };
      return {
        generatedAt: Date.now(),
        provider: resolution.provider,
        resourceId: resolution.resourceId,
        status: 'ready',
        summary: SUMMARIES[url](resolution.data),
      };
    },
    store,
  };
}

export default function SmartChipDemo() {
  const [access, setAccess] = React.useState<Access>(VIEWERS[0]);
  const [workspace] = React.useState(createWorkspace);
  const viewerLabelId = React.useId();

  const viewAs = (next: Access) => {
    setAccess(next);
    workspace.store.setViewerKey(keyOf(next));
  };

  const editor = useCreateEditor({
    initialValue: BRIEF,
    plugins: [
      ...BasicBlocksKit,
      ...BasicMarksKit,
      ...LinkKit,
      SmartChipPlugin.configure({ inputRules: [SmartChipRules.paste()] }),
      nodeView({
        component: SmartChipElement,
        hydrate: 'eager',
        type: SmartChipPlugin.key,
      }),
      provide(slotFacet, {
        component: (
          slotProps: Omit<
            React.ComponentProps<typeof SmartChipCombobox>,
            'items'
          >
        ) => <SmartChipCombobox {...slotProps} items={CATALOG} />,
        name: 'afterEditable',
        pluginKey: SmartChipPlugin.key,
      }),
    ],
  });

  return (
    <SmartChipProvider
      {...workspace}
      onConnectProvider={(provider) =>
        viewAs({ ...access, providers: [...access.providers, provider] })
      }
    >
      <EditorRoot editor={editor}>
        <div className="mx-auto flex h-full min-h-0 w-full max-w-4xl flex-col p-2 sm:p-4">
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-background">
            <div className="flex min-h-11 flex-wrap items-center justify-between gap-2 border-b border-border px-2 py-1.5">
              <div className="flex min-w-0 items-center gap-2">
                <span className="inline-flex shrink-0 items-center gap-1.5 px-1 text-xs text-muted-foreground">
                  <PlugIcon className="size-3.5 shrink-0" />
                  <span>
                    {access.providers.length} of {CATALOG.length} apps
                    <span className="max-sm:sr-only"> connected</span>
                  </span>
                </span>
                <SmartChipToolbarButton />
              </div>
              <div
                aria-labelledby={viewerLabelId}
                className="inline-flex shrink-0 items-center rounded-lg bg-muted p-0.5"
                role="group"
              >
                <span
                  className="px-2 text-xs text-muted-foreground max-sm:sr-only"
                  id={viewerLabelId}
                >
                  Viewing as
                </span>
                {VIEWERS.map((viewer) => (
                  <Button
                    aria-pressed={access.id === viewer.id}
                    className="h-7 px-2 text-xs text-muted-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-xs aria-pressed:hover:bg-background sm:px-2.5 sm:text-sm dark:aria-pressed:bg-input/50 dark:aria-pressed:hover:bg-input/50"
                    key={viewer.id}
                    onClick={() => viewAs(viewer)}
                    size="sm"
                    type="button"
                    variant="ghost"
                  >
                    {viewer.id}
                  </Button>
                ))}
              </div>
            </div>

            <EditorFrame className="min-h-0 flex-1">
              <EditorContainer>
                <Editor
                  className="pt-3 pb-8 sm:pt-5 sm:pb-12 [&_h1:first-child]:mt-0"
                  placeholder="Type @ to insert a live chip, or paste a GitHub, Linear, HubSpot, or Salesforce URL..."
                  variant="default"
                />
              </EditorContainer>
            </EditorFrame>
          </div>
        </div>
      </EditorRoot>
    </SmartChipProvider>
  );
}
