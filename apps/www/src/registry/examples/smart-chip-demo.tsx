'use client';

import { LockIcon } from 'lucide-react';
import type { Descendant, EditorDocumentValue } from 'platejs';
import { EditorRoot, useCreateEditor } from 'platejs/react';
import {
  type SmartChipAppearance,
  type SmartChipProviderId,
  type SmartChipResolution,
  type SmartChipResolvedData,
  buildProjectedSmartChipSummary,
  collapseInaccessibleResolution,
  parseSmartChipUrl,
  projectSmartChipFields,
  SMART_CHIP_ALL_FIELDS,
} from 'platejs/smart-chip';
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
    hidden: new Set(['amount']),
    id: 'Engineering',
    providers: ['github', 'linear', 'hubspot', 'salesforce'],
  },
  {
    hidden: new Set(['assignee', 'ci']),
    id: 'Sales',
    providers: ['linear', 'hubspot', 'salesforce'],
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
    amount: '$240,000 ARR',
    owner: 'Elena Morales',
    status: { label: 'Negotiation', tone: 'in_progress' },
    title: 'Northstar Financial Renewal',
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
    status: { label: 'Commit', tone: 'in_progress' },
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

  return {
    getAvailableActions: ({ resolution }) =>
      resolution.status === 'resolved' &&
      resolution.provider === 'salesforce' &&
      resolution.data.stage !== ADVANCE.payload.stage
        ? [ADVANCE]
        : [],
    onExecuteAction: async ({ action, idempotencyKey, ifMatch, url }) => {
      await wait(500);
      const viewerKey = store.getViewerKey();
      const parsed = parseSmartChipUrl(url);
      const record = live.get(url);
      if (!parsed || !record || !viewerKey.startsWith('Sales:')) {
        return { status: 'forbidden' };
      }
      if (ifMatch !== record.etag) {
        return { currentEtag: record.etag, status: 'conflict' };
      }
      const { stage } = ADVANCE.payload;
      const etag = `v${Number(record.etag.slice(1)) + 1}`;
      const status = { label: stage, tone: 'done' } as const;
      live.set(url, { data: { ...record.data, stage, status }, etag });

      return {
        action,
        auditReceipt: `psc1.${idempotencyKey.replaceAll('-', '').slice(0, 20)}`,
        etag,
        provider: parsed.provider,
        resolution: resolve(viewerKey, url),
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
        summary: buildProjectedSmartChipSummary(resolution),
      };
    },
    store,
  };
}

export default function SmartChipDemo() {
  const [access, setAccess] = React.useState<Access>(VIEWERS[0]);
  const [workspace] = React.useState(createWorkspace);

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
      SmartChipPlugin.configure({
        component: SmartChipElement,
        inputRules: [SmartChipRules.paste()],
        slots: {
          afterEditable: (slotProps) => (
            <SmartChipCombobox {...slotProps} items={CATALOG} />
          ),
        },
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
        <div className="mx-auto flex h-full min-h-0 w-full max-w-4xl flex-col p-4">
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-background">
            <div className="flex min-h-11 flex-wrap items-center justify-between gap-2 border-b border-border px-2 py-1.5">
              <div className="flex min-w-0 items-center gap-2">
                <span className="inline-flex shrink-0 items-center gap-1.5 px-1 text-xs text-muted-foreground">
                  <LockIcon className="size-3.5 shrink-0" />
                  <span>{`${access.providers.length} of ${VIEWERS[0].providers.length} apps connected`}</span>
                </span>
                <SmartChipToolbarButton />
              </div>
              <div
                aria-label="View as"
                className="inline-flex shrink-0 rounded-lg bg-muted p-0.5"
                role="group"
              >
                {VIEWERS.map((viewer) => (
                  <Button
                    aria-pressed={access.id === viewer.id}
                    className="h-7 px-2.5 text-muted-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-xs aria-pressed:hover:bg-background dark:aria-pressed:bg-input/50 dark:aria-pressed:hover:bg-input/50"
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
                  className="pt-6 pb-16"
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
