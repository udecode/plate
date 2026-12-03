'use client';

import { LockIcon } from 'lucide-react';
import type { Descendant, EditorDocumentValue } from 'platejs';
import { EditorRoot, useCreateEditor } from 'platejs/react';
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
import { ListKit } from '@/registry/components/editor/list';
import {
  createSmartChipStore,
  SmartChipCombobox,
  SmartChipElement,
  SmartChipPlugin,
  SmartChipProvider,
  SmartChipToolbarButton,
} from '@/registry/components/editor/smart-chip';
import {
  type SmartChipProviderId,
  type SmartChipResolution,
  type SmartChipResolvedData,
  collapseInaccessibleResolution,
  parseSmartChipUrl,
  projectSmartChipFields,
} from '@/registry/components/editor/smart-chip-engine';
import { SmartChipRules } from '@/registry/components/editor/smart-chip-plugin';

const VIEWERS = [
  {
    fields: {
      github: ['title', 'status', 'assignee', 'ci', 'updatedAt'],
      hubspot: ['title', 'status', 'stage'],
      linear: ['title', 'status', 'assignee', 'priority', 'updatedAt'],
    },
    id: 'Engineering',
    providers: ['github', 'linear', 'hubspot'],
  },
  {
    fields: {
      github: ['status'],
      hubspot: ['title', 'status', 'stage', 'amount', 'owner', 'updatedAt'],
      linear: ['title', 'status', 'priority'],
    },
    id: 'Sales',
    providers: ['linear', 'hubspot'],
  },
  {
    fields: { github: [], hubspot: [], linear: [] },
    id: 'Guest',
    providers: [],
  },
] as const;

const PROVIDERS = VIEWERS[0].providers;
const PR = 'https://github.com/acme/checkout/pull/412';
const ISSUE = 'https://github.com/acme/checkout/issues/438';
const LINEAR = 'https://linear.app/acme/issue/ENG-142';
const DEAL = 'https://app.hubspot.com/contacts/482190/record/0-3/9042';

const RECORDS: Readonly<Record<string, SmartChipResolvedData>> = {
  [DEAL]: {
    amount: '$240,000 ARR',
    owner: 'Elena Morales',
    stage: 'Legal Review',
    status: { label: 'Negotiation', tone: 'in_progress' },
    title: 'Northstar Financial Renewal',
    updatedAt: '12m ago',
  },
  [ISSUE]: {
    assignee: { name: 'Devon Park' },
    ci: { label: '1 check failing', state: 'failing' },
    status: { label: 'Open', tone: 'open' },
    title: 'Failover retry queue spike',
    updatedAt: '34m ago',
  },
  [LINEAR]: {
    assignee: { name: 'Samir Patel' },
    priority: 'High',
    status: { label: 'In Progress', tone: 'in_progress' },
    title: 'Per-viewer OAuth token proxy',
    updatedAt: '4m ago',
  },
  [PR]: {
    assignee: { name: 'Maya Chen' },
    ci: { label: '14/14 checks passing', state: 'passing' },
    status: { label: 'Merged', tone: 'merged' },
    title: 'Webhook idempotency checks',
    updatedAt: '8m ago',
  },
};

const CATALOG = [PR, ISSUE, LINEAR, DEAL].flatMap((url) => {
  const parsed = parseSmartChipUrl(url);
  return parsed
    ? [{ label: parsed.fallbackLabel, provider: parsed.provider, url }]
    : [];
});

const chip = (url: string) => ({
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

const bullet = (lead: string, url: string, rest: string) => ({
  children: [{ bold: true, text: lead }, chip(url), { text: rest }],
  indent: 1,
  listType: 'bulleted',
  type: 'paragraph',
});

const heading = (level: number, text: string) => ({
  ...p(text),
  level,
  type: 'heading',
});

const BRIEF: EditorDocumentValue = {
  children: [
    heading(1, 'Q4 Checkout Launch'),
    p(
      'Checkout v3 opens to enterprise accounts on November 18. Traffic ramps from 10% to 100% once retry stability clears and legal sign-off closes.'
    ),
    heading(2, 'Release Status'),
    bullet('Shipped: ', PR, ' prevents duplicate charges.'),
    bullet('Blocker: ', ISSUE, ' must close before the 25% ramp.'),
    bullet('In flight: ', LINEAR, ' enters security review.'),
    heading(2, 'Commercial Handoff'),
    p(
      chip(DEAL),
      ' is the first account moving to the new checkout. Go-live follows legal sign-off, and support owns the runbook from launch day.'
    ),
  ],
};

function resolveChip(
  viewerKey: string,
  url: string,
  appearance: 'card' | 'inline'
): SmartChipResolution {
  const viewer =
    VIEWERS.find((entry) => viewerKey.startsWith(entry.id)) ?? VIEWERS[2];
  const parsed = parseSmartChipUrl(url);
  const record = parsed && RECORDS[parsed.canonicalUrl];
  if (!parsed || !record) return collapseInaccessibleResolution('not_found');
  if (!viewerKey.includes(parsed.provider)) {
    return { provider: parsed.provider, status: 'unauthorized' };
  }
  const fields = viewer.fields[parsed.provider];
  if (fields.length === 0) return collapseInaccessibleResolution('forbidden');

  return {
    appearance,
    data: projectSmartChipFields(record, fields),
    fetchedAt: Date.now(),
    kind: parsed.kind,
    provider: parsed.provider,
    resourceId: parsed.resourceId,
    status: 'resolved',
  };
}

export default function SmartChipDemo() {
  const [access, setAccess] = React.useState<
    Readonly<{ id: string; providers: readonly SmartChipProviderId[] }>
  >(VIEWERS[0]);
  const [store] = React.useState(() =>
    createSmartChipStore({
      batchWindowMs: 0,
      resolveBatch: ({ appearance, urls, viewerKey }) =>
        Promise.resolve(
          Object.fromEntries(
            urls.map((url) => [url, resolveChip(viewerKey, url, appearance)])
          )
        ),
      viewerKey: `${VIEWERS[0].id}:${PROVIDERS.join(',')}`,
    })
  );

  const viewAs = (next: typeof access) => {
    setAccess(next);
    store.setViewerKey(`${next.id}:${next.providers.join(',')}`);
  };

  const editor = useCreateEditor({
    initialValue: BRIEF,
    plugins: [
      ...BasicBlocksKit,
      ...BasicMarksKit,
      ...ListKit,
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
      onConnectProvider={(provider) =>
        viewAs({
          ...access,
          providers: access.providers.includes(provider)
            ? access.providers
            : [...access.providers, provider],
        })
      }
      store={store}
    >
      <EditorRoot editor={editor}>
        <div className="mx-auto w-full max-w-4xl p-4">
          <div className="overflow-hidden rounded-xl border border-border bg-background">
            <div className="flex h-11 items-center justify-between gap-2 border-b border-border px-2">
              <div className="flex min-w-0 items-center gap-2">
                <span className="inline-flex min-w-0 items-center gap-1.5 px-1 text-xs text-muted-foreground">
                  <LockIcon className="size-3.5 shrink-0" />
                  <span className="truncate">
                    {access.providers.length} of {PROVIDERS.length} apps
                    connected
                  </span>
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

            <EditorFrame>
              <EditorContainer>
                <Editor
                  className="pt-6 pb-16"
                  placeholder="Type @ to insert a live chip, or paste a GitHub, Linear, or HubSpot URL..."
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
