'use client';

import { EyeIcon, PenLineIcon } from 'lucide-react';
import type { EditorDocumentValue } from 'platejs';
import { BaseCalloutPlugin } from 'platejs/callout';
import { GMAIL_CLIP_LIMIT_BYTES } from 'platejs/emailpress';
import { EditorRoot, useCreateEditor, useEditorSelector } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import { ColumnKit } from '@/registry/components/editor/column';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import {
  EmailPressKit,
  EmailPressPreviewPanel,
  EmailPressToolbar,
} from '@/registry/components/editor/emailpress';
import {
  compileAcceptedEmailPressIssue,
  createCtaButtonNode,
  createPaywallNode,
} from '@/registry/components/editor/emailpress-plugin';
import { FootnoteKit } from '@/registry/components/editor/footnote';
import { ListKit } from '@/registry/components/editor/list';
import { Toolbar } from '@/registry/components/editor/toolbar';

const ISSUE: EditorDocumentValue = {
  children: [
    {
      children: [{ text: 'Night Trains Are Selling Out Again' }],
      level: 1,
      type: 'heading',
    },
    {
      audience: { channels: 'email', minTier: 'public' },
      children: [
        {
          text: "Inbox note: Reply with your favorite overnight route. We are mapping reader picks for Friday's issue.",
        },
      ],
      type: 'paragraph',
    },
    {
      children: [
        {
          text: 'Spring sleepers out of Vienna, Zurich and Brussels are already waitlisted, and operators are adding cars instead of cutting fares',
        },
        { children: [{ text: '' }], ref: '1', type: 'footnoteReference' },
        { text: '. Want a berth in May? Book this week.' },
      ],
      type: 'paragraph',
    },
    {
      children: [
        {
          bentoCard: { badge: 'LEAD STORY', surface: 'accent' },
          children: [
            {
              children: [{ text: 'Vienna to Paris in 13 Hours' }],
              level: 3,
              type: 'heading',
            },
            {
              children: [
                {
                  text: 'Refurbished sleeper cabins now beat the short-haul flight door to door once you count airport transfers, security queues and a hotel night.',
                },
              ],
              type: 'paragraph',
            },
          ],
          type: 'column',
          width: 2,
        },
        {
          bentoCard: { badge: 'Q3 BOOKINGS', surface: 'subtle' },
          children: [
            { children: [{ text: '+38%' }], level: 2, type: 'heading' },
            {
              children: [
                { text: 'Year-over-year sleeper demand across 14 corridors.' },
              ],
              type: 'paragraph',
            },
          ],
          type: 'column',
          width: 1,
        },
      ],
      type: 'columnGroup',
    },
    createCtaButtonNode({
      label: 'Explore the corridor map',
      url: 'https://northwind.example/routes/42',
    }),
    createPaywallNode({
      body: 'Paid members get our 14-corridor fare comparison, cabin scorecards, and booking-window calendar.',
      ctaUrl: 'https://northwind.example/subscribe',
      heading: 'Continue reading with Paid membership',
    }),
    {
      children: [
        { text: 'Paid Breakdown: Where Sleeper Fares Beat Rail Passes' },
      ],
      level: 2,
      type: 'heading',
    },
    {
      children: [
        {
          text: 'Booked 60 days out, a couchette berth undercuts a pass reservation plus a budget hotel on 9 of 14 corridors. Inside three weeks the pass wins everywhere except Brussels to Prague',
        },
        { children: [{ text: '' }], ref: '2', type: 'footnoteReference' },
        { text: '.' },
      ],
      type: 'paragraph',
    },
    {
      children: [
        {
          children: [{ text: "European rail operators' Q3 passenger report." }],
          type: 'paragraph',
        },
      ],
      ref: '1',
      type: 'footnoteDefinition',
    },
    {
      children: [
        {
          children: [{ text: 'Paid-member fare audit across 14 corridors.' }],
          type: 'paragraph',
        },
      ],
      ref: '2',
      type: 'footnoteDefinition',
    },
  ],
};

const PUBLICATION = 'Northwind Dispatch';
const ISSUE_LINKS = {
  canonicalUrl: 'https://northwind.example/issues/42',
  footerAddress: 'Northwind Dispatch · 18 Rue du Bailli, Brussels',
  publicationName: PUBLICATION,
  unsubscribeUrl: 'https://northwind.example/unsubscribe?token=preview',
};

function GmailSizePill({ subject }: Readonly<{ subject: string }>) {
  const doc = useEditorSelector((editor) => editor.read.value(), {
    dependsOn: 'document',
  });
  const { byteLength: bytes } = compileAcceptedEmailPressIssue(doc, {
    ...ISSUE_LINKS,
    subject,
    tier: 'free',
  }).email;

  return (
    <span
      className={cn(
        'hidden rounded-full px-2.5 py-0.5 text-xs font-medium tabular-nums sm:inline',
        bytes > GMAIL_CLIP_LIMIT_BYTES
          ? 'bg-destructive/15 text-destructive'
          : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
      )}
      title="Gmail clips emails above 100 KB"
    >
      {(bytes / 1024).toFixed(1)} KB / 100 KB
    </span>
  );
}

function IssuePreview({ subject }: Readonly<{ subject: string }>) {
  const doc = useEditorSelector((editor) => editor.read.value(), {
    dependsOn: 'document',
  });

  return (
    <EmailPressPreviewPanel
      {...ISSUE_LINKS}
      className="rounded-none border-0 bg-transparent"
      document={doc}
      subject={subject}
    />
  );
}

export default function EmailPressDemo() {
  const [view, setView] = React.useState<'compose' | 'preview'>('compose');
  const [subject, setSubject] = React.useState(
    'Sleepers sell out by Thursday: your night-train playbook'
  );

  const editor = useCreateEditor({
    initialValue: ISSUE,
    plugins: [
      ...BasicBlocksKit,
      ...BasicMarksKit,
      BaseCalloutPlugin,
      ...ColumnKit,
      ...ListKit,
      ...FootnoteKit,
      ...EmailPressKit,
    ],
  });

  return (
    <EditorRoot editor={editor}>
      <div className="mx-auto w-full max-w-5xl p-4">
        <div className="flex min-h-[calc(100dvh-2rem)] flex-col overflow-hidden rounded-xl border border-border bg-background">
          <div className="flex h-11 items-center justify-between gap-2 border-b border-border px-2">
            {view === 'compose' ? (
              <Toolbar className="border-none bg-transparent p-0">
                <EmailPressToolbar />
              </Toolbar>
            ) : (
              <span className="min-w-0 truncate px-2 text-sm text-muted-foreground">
                {subject}
              </span>
            )}
            <div className="flex shrink-0 items-center gap-2">
              {view === 'compose' ? <GmailSizePill subject={subject} /> : null}
              <div className="inline-flex rounded-lg bg-muted p-0.5">
                {(
                  [
                    ['compose', <PenLineIcon key="c" />, 'Compose'],
                    ['preview', <EyeIcon key="p" />, 'Preview'],
                  ] as const
                ).map(([value, icon, label]) => (
                  <Button
                    aria-pressed={view === value}
                    className={cn(
                      'h-7',
                      view === value
                        ? 'bg-background shadow-xs hover:bg-background dark:bg-input/50 dark:hover:bg-input/50'
                        : 'text-muted-foreground'
                    )}
                    key={value}
                    onClick={() => setView(value)}
                    size="sm"
                    type="button"
                    variant="ghost"
                  >
                    {icon}
                    {label}
                  </Button>
                ))}
              </div>
            </div>
          </div>

          {view === 'compose' ? (
            <EditorFrame>
              <div className="mx-auto flex w-full max-w-[748px] flex-wrap items-center gap-x-3 gap-y-1 px-6 pt-5">
                <span className="text-xs font-semibold tracking-wider text-muted-foreground uppercase">
                  {PUBLICATION} · Issue #42
                </span>
                <input
                  aria-label="Email subject"
                  className="min-w-48 flex-1 rounded-md bg-transparent px-1 py-0.5 text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 dark:bg-transparent"
                  onChange={(e) => setSubject(e.target.value)}
                  value={subject}
                />
              </div>
              <EditorContainer>
                <Editor
                  className="pt-2 pb-16"
                  placeholder="Write this week's issue…"
                  variant="default"
                />
              </EditorContainer>
            </EditorFrame>
          ) : (
            <IssuePreview subject={subject} />
          )}
        </div>
      </div>
    </EditorRoot>
  );
}
