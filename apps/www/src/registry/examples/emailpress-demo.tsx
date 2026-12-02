'use client';

import type { EditorDocumentValue } from 'platejs';
import { BaseCalloutPlugin } from 'platejs/callout';
import { EditorRoot, useCreateEditor, useEditorSelector } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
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
  GMAIL_CLIP_LIMIT_BYTES,
  renderStaticEmailHtml,
} from '@/registry/components/editor/emailpress-compiler';
import {
  createCtaButtonNode,
  createPaywallNode,
} from '@/registry/components/editor/emailpress-plugin';
import { FootnoteKit } from '@/registry/components/editor/footnote';
import { ListKit } from '@/registry/components/editor/list';
import { Toolbar } from '@/registry/components/editor/toolbar';

const INITIAL_NEWSLETTER: EditorDocumentValue = {
  children: [
    {
      children: [
        { text: 'Systems Notes #42: Designing Local-First Bento Newsletters' },
      ],
      id: 'ep-title',
      level: 1,
      type: 'heading',
    },
    {
      audience: { channels: 'email', minTier: 'public' },
      children: [
        {
          text: 'Inbox note: Hit reply anytime. Every reply lands directly in our editorial desk.',
        },
      ],
      id: 'ep-inbox-note',
      type: 'paragraph',
    },
    {
      children: [
        {
          text: 'Modern engineering teams publish release notes, changelogs, and research dispatches across both the web and email. Writing once and compiling directly to semantic web HTML and Outlook-safe table layouts eliminates copy-paste drift',
        },
        { children: [{ text: '' }], ref: '1', type: 'footnoteReference' },
        { text: '.' },
      ],
      id: 'ep-intro',
      type: 'paragraph',
    },
    {
      children: [
        {
          bentoCard: {
            badge: 'ARCHITECTURE',
            padding: 'md',
            radius: 'lg',
            surface: 'accent',
          },
          children: [
            {
              children: [{ text: 'Single AST, Two Targets' }],
              id: 'ep-card-1-h',
              level: 3,
              type: 'heading',
            },
            {
              children: [
                {
                  text: 'Bento column rows compile into responsive CSS flex on the web and fluid-hybrid MSO ghost tables in Outlook and Gmail.',
                },
              ],
              id: 'ep-card-1-p',
              type: 'paragraph',
            },
          ],
          id: 'ep-col-1',
          type: 'column',
          width: 2,
        },
        {
          bentoCard: {
            badge: 'INBOX BUDGET',
            padding: 'md',
            radius: 'lg',
            surface: 'subtle',
          },
          children: [
            {
              children: [{ text: '< 100 KB' }],
              id: 'ep-card-2-h',
              level: 2,
              type: 'heading',
            },
            {
              children: [
                {
                  text: 'Inline styles with zero CSS nesting stay safely beneath Gmail clipping limits.',
                },
              ],
              id: 'ep-card-2-p',
              type: 'paragraph',
            },
          ],
          id: 'ep-col-2',
          type: 'column',
          width: 1,
        },
      ],
      id: 'ep-bento-row',
      type: 'columnGroup',
    },
    {
      children: [
        {
          text: 'Fluid-hybrid Bento columns stack cleanly on mobile without media queries.',
        },
      ],
      id: 'ep-list-1',
      listType: 'bulleted',
      type: 'paragraph',
    },
    {
      children: [
        {
          text: 'Server-side AST pruning strips paid blocks before HTML, text, or RSS output.',
        },
      ],
      id: 'ep-list-2',
      listType: 'bulleted',
      type: 'paragraph',
    },
    createCtaButtonNode({
      align: 'center',
      label: 'Explore the Dual Publisher Guide',
      url: 'https://platejs.org/docs/examples/export',
      variant: 'primary',
    }),
    createPaywallNode({
      body: 'Paid members get the full Outlook 120 DPI table benchmarks and our Cloudflare Worker broadcast blueprint.',
      ctaLabel: 'Unlock Paid Edition',
      ctaUrl: 'https://platejs.org/pricing',
      heading: 'Continue reading with Paid membership',
      minTier: 'paid',
    }),
    {
      children: [
        { text: 'Paid Deep Dive: Outlook 120 DPI & Dark-Mode Benchmarks' },
      ],
      id: 'ep-paid-heading',
      level: 2,
      type: 'heading',
    },
    {
      children: [
        {
          text: 'Classic Outlook Desktop scales fixed-pixel ghost tables at 96 vs 120 DPI. Subtracting explicit gutter widths from the 600 px container prevents column wrap while keeping Apple Mail list markers legible in dark mode',
        },
        { children: [{ text: '' }], ref: '2', type: 'footnoteReference' },
        { text: '.' },
      ],
      id: 'ep-paid-body',
      type: 'paragraph',
    },
    {
      children: [
        {
          children: [
            {
              text: 'Verified across Apple Mail, Gmail Web/iOS, and Classic Outlook.',
            },
          ],
          id: 'ep-fn-1-p',
          type: 'paragraph',
        },
      ],
      id: 'ep-fn-1',
      ref: '1',
      type: 'footnoteDefinition',
    },
    {
      children: [
        {
          children: [
            {
              text: 'Full 120 DPI regression matrix reserved for paid subscribers.',
            },
          ],
          id: 'ep-fn-2-p',
          type: 'paragraph',
        },
      ],
      id: 'ep-fn-2',
      ref: '2',
      type: 'footnoteDefinition',
    },
  ],
};

const DEMO_CANONICAL_URL = 'https://dispatch.example/issues/42';
const DEMO_FOOTER_ADDRESS = 'Systems Notes Press · 42 Rue Royale, Brussels';
const DEMO_UNSUBSCRIBE_URL =
  'https://dispatch.example/unsubscribe?token=preview';

function LiveByteBadge({
  publicationName,
  subject,
  tier,
}: Readonly<{
  publicationName: string;
  subject: string;
  tier: 'free' | 'paid' | 'public';
}>) {
  const doc = useEditorSelector((editor) => editor.read.value(), {
    dependsOn: 'document',
  });

  const bytes = React.useMemo(() => {
    try {
      return renderStaticEmailHtml(doc, {
        footerAddress: DEMO_FOOTER_ADDRESS,
        publicationName,
        subject,
        tier,
        unsubscribeUrl: DEMO_UNSUBSCRIBE_URL,
        viewInBrowserUrl: DEMO_CANONICAL_URL,
      }).byteLength;
    } catch {
      return 0;
    }
  }, [doc, publicationName, subject, tier]);

  const kb = (bytes / 1024).toFixed(1);
  const clipped = bytes > GMAIL_CLIP_LIMIT_BYTES;

  return (
    <span
      className={
        clipped
          ? 'rounded-full bg-destructive/15 px-2.5 py-0.5 text-xs font-medium text-destructive'
          : 'rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-xs font-medium text-emerald-700 dark:text-emerald-300'
      }
    >
      {kb} KB / 100 KB
    </span>
  );
}

function PreviewBridge({
  onTierChange,
  publicationName,
  subject,
  tier,
}: Readonly<{
  onTierChange: (tier: 'free' | 'paid' | 'public') => void;
  publicationName: string;
  subject: string;
  tier: 'free' | 'paid' | 'public';
}>) {
  const doc = useEditorSelector((editor) => editor.read.value(), {
    dependsOn: 'document',
  });
  return (
    <EmailPressPreviewPanel
      canonicalUrl={DEMO_CANONICAL_URL}
      document={doc}
      footerAddress={DEMO_FOOTER_ADDRESS}
      onTierChange={onTierChange}
      publicationName={publicationName}
      subject={subject}
      tier={tier}
      unsubscribeUrl={DEMO_UNSUBSCRIBE_URL}
    />
  );
}

export default function EmailPressDemo() {
  const [view, setView] = React.useState<'compose' | 'preview'>('compose');
  const [tier, setTier] = React.useState<'free' | 'paid' | 'public'>('free');
  const [subject, setSubject] = React.useState(
    'Systems Notes #42: Designing Local-First Bento Newsletters'
  );
  const publicationName = 'Systems Notes';

  const editor = useCreateEditor({
    initialValue: INITIAL_NEWSLETTER,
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
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-3 p-4">
      <EditorRoot editor={editor}>
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-card px-3 py-2">
          <div className="flex flex-wrap items-center gap-2">
            <Toolbar className="border-none p-0">
              <EmailPressToolbar />
            </Toolbar>
          </div>
          <div className="flex items-center gap-2">
            <LiveByteBadge
              publicationName={publicationName}
              subject={subject}
              tier={tier}
            />
            <div className="inline-flex gap-1 rounded-lg border border-border bg-muted/40 p-1">
              <Button
                onClick={() => setView('compose')}
                size="sm"
                type="button"
                variant={view === 'compose' ? 'default' : 'ghost'}
              >
                Compose
              </Button>
              <Button
                onClick={() => setView('preview')}
                size="sm"
                type="button"
                variant={view === 'preview' ? 'default' : 'ghost'}
              >
                Preview &amp; Publish
              </Button>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 rounded-xl border border-border bg-card px-3 py-2">
          <span className="text-xs font-medium text-muted-foreground">
            Subject
          </span>
          <Input
            aria-label="Newsletter subject"
            className="h-8 border-none bg-transparent px-1 font-medium shadow-none focus-visible:ring-0"
            onChange={(e) => setSubject(e.target.value)}
            value={subject}
          />
        </div>

        {view === 'compose' ? (
          <EditorFrame className="min-h-[540px] rounded-xl border border-border bg-background">
            <EditorContainer>
              <Editor
                placeholder="Write your Bento newsletter issue..."
                variant="default"
              />
            </EditorContainer>
          </EditorFrame>
        ) : (
          <PreviewBridge
            onTierChange={setTier}
            publicationName={publicationName}
            subject={subject}
            tier={tier}
          />
        )}
      </EditorRoot>
    </div>
  );
}
