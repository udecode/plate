'use client';

import type { Descendant, EditorDocumentValue } from 'platejs';
import { EditorRoot, useCreateEditor } from 'platejs/react';
import * as React from 'react';

import { BasicNodesKit } from '@/registry/components/editor/basic-nodes';
import {
  DocumentTabsKit,
  DocumentTabsWorkspace,
} from '@/registry/components/editor/document-tabs';
import { LinkKit } from '@/registry/components/editor/link';
import { ListKit } from '@/registry/components/editor/list';
import { MarkdownKit } from '@/registry/components/editor/markdown';
import { TocKit } from '@/registry/components/editor/toc';

const inline = (parts: ReadonlyArray<Descendant | string>) =>
  parts.map((part) => (typeof part === 'string' ? { text: part } : part));

const h = (level: number, text: string) => ({
  children: [{ text }],
  level,
  type: 'heading',
});

const p = (...parts: Array<Descendant | string>) => ({
  children: inline(parts),
  type: 'paragraph',
});

const li = (...parts: Array<Descendant | string>) => ({
  ...p(...parts),
  indent: 1,
  listType: 'bulleted',
});

const todo = (checked: boolean, ...parts: Array<Descendant | string>) => ({
  ...p(...parts),
  checked,
  indent: 1,
  listType: 'task',
});

const b = (text: string) => ({ bold: true, text });

const tabLink = (text: string, tabId: string) => ({
  children: [{ text }],
  type: 'link',
  url: `?tab=${tabId}`,
});

const INITIAL_DOCUMENT_TABS_VALUE: EditorDocumentValue = {
  children: [
    h(1, 'Meridian Pay — SEPA Instant Launch'),
    p(
      'On ',
      b('March 3'),
      ', euro payouts move from next-day batches to SEPA Instant: funds land in under ten seconds, 24/7, in all 36 SEPA countries. Settlement terms with our sponsor bank are locked in the ',
      tabLink('Partner SLA', 'partner-sla'),
      ', and every cutover owner is listed in the ',
      tabLink('Go-Live Checklist', 'go-live'),
      '.'
    ),
    h(2, 'Key Targets'),
    li(b('< 10 s'), ' payout confirmation for 99.5% of transfers'),
    li(b('4,200 merchants'), ' moved off batch payouts by the end of Q2'),
    li(b('0.6%'), ' maximum reject rate across the first 30 days'),
    li(
      b('€1.8M'),
      ' yearly savings from retiring the batch reconciliation job'
    ),
    h(2, 'Launch Scope'),
    {
      children: [
        p(
          'In scope: EUR payouts, refunds and Verification of Payee name checks. Out of scope until Q3: request-to-pay and non-euro corridors.'
        ),
      ],
      type: 'blockquote',
    },
  ],
  roots: {
    'doc-tabs': [
      {
        children: [{ text: '' }],
        iconEmoji: '📄',
        layout: 'pageless',
        tabId: 'main',
        title: 'Overview',
        type: 'documentTabMain',
      },
      {
        childRoots: { content: 'tab:rollout-plan' },
        children: [{ text: '' }],
        iconEmoji: '📐',
        layout: 'paged',
        pageMargins: 72,
        pagePreset: 'letter',
        parentTabId: 'main',
        tabId: 'rollout-plan',
        title: 'Rollout Plan',
        type: 'documentTab',
      },
      {
        childRoots: { content: 'tab:partner-sla' },
        children: [{ text: '' }],
        iconEmoji: '📋',
        layout: 'paged',
        pageMargins: 56,
        pagePreset: 'a4',
        parentTabId: 'rollout-plan',
        tabId: 'partner-sla',
        title: 'Partner SLA',
        type: 'documentTab',
      },
      {
        childRoots: { content: 'tab:go-live' },
        children: [{ text: '' }],
        iconEmoji: '🚀',
        layout: 'pageless',
        tabId: 'go-live',
        title: 'Go-Live Checklist',
        type: 'documentTab',
      },
    ],
    'tab:go-live': [
      h(1, 'Go-Live Checklist'),
      p(
        'Cutover window: ',
        b('Monday, March 3, 06:00–08:00 CET'),
        '. Tick each item as it lands so the bridge call stays short.'
      ),
      h(2, 'Before Cutover'),
      todo(true, b('Treasury'), ' — prefund €2.5M at Banca Aurelia'),
      todo(true, b('Payments Eng'), ' — route payouts through TIPS for pilot'),
      todo(false, b('Compliance'), ' — approve Verification of Payee copy'),
      todo(false, b('Support'), ' — publish the merchant FAQ and macros'),
      todo(false, b('Risk'), ' — raise velocity limits for instant payouts'),
      h(2, 'Sign-Off'),
      p(
        'Go/no-go call at 05:30 CET. ',
        b('Priya Raman'),
        ' (Head of Payments) and ',
        b('Tomás Ruiz'),
        ' (CFO) sign off; ',
        b('Jonas Weber'),
        ' owns rollback.'
      ),
    ],
    'tab:partner-sla': [
      h(1, 'Partner SLA — Banca Aurelia'),
      p(
        'Service terms agreed with Banca Aurelia, our sponsor bank for TIPS settlement, effective March 1. Filed in A4 for the bank’s legal team. Launch context lives in the ',
        tabLink('Overview', 'main'),
        '.'
      ),
      h(2, 'Settlement Windows'),
      li(b('24/7/365'), ' instant settlement with no cut-off times'),
      li(b('16:00 CET'), ' liquidity top-up deadline on business days'),
      li(b('€2.5M'), ' minimum prefunded balance, checked hourly'),
      li(b('06:00 CET'), ' daily camt.053 statement delivery'),
      h(2, 'Webhook Retries'),
      li(
        b('5 attempts'),
        ' with backoff at 30 s, 2 min, 10 min, 1 h and 6 h, then a P2 ticket'
      ),
      li(
        b('Idempotent'),
        ' delivery: duplicates carry the same event ID and are acknowledged with HTTP 200'
      ),
      h(2, 'Escalation'),
      li(b('P1 outage'), ' — bank on-call, 15-minute response, 24/7'),
      li(b('P2 degraded'), ' — shared service desk, 4-hour response'),
      li(b('Commercial'), ' — Lena Hoffmann, relationship manager'),
    ],
    'tab:rollout-plan': [
      h(1, 'Rollout Plan'),
      p(
        'Printable brief for the Thursday steering review. Targets come from the ',
        tabLink('Overview', 'main'),
        '; bank-side timings are fixed by the ',
        tabLink('Partner SLA', 'partner-sla'),
        '.'
      ),
      h(2, 'Phase 1 — Pilot, Feb 10 to Feb 28'),
      li(b('120 merchants'), ' in Germany and the Netherlands, invited by AMs'),
      li(b('€15,000'), ' per-transfer cap while the batch rail runs in shadow'),
      li(b('09:30 CET'), ' daily reconciliation review with Treasury'),
      h(2, 'Phase 2 — General Availability, March 3'),
      li(b('20% of merchants'), ' per day over five business days'),
      li(b('€100,000'), ' cap once rejects stay under 0.6% for seven days'),
      h(2, 'Fallback'),
      p(
        'If confirmation latency stays above 20 seconds for 15 minutes, the router sends new payouts back to next-day SEPA Credit Transfer. Merchants need to do nothing, and no payout is sent twice.'
      ),
    ],
  },
};

export default function DocumentTabsDemo() {
  const editor = useCreateEditor({
    initialValue: INITIAL_DOCUMENT_TABS_VALUE,
    plugins: [
      ...BasicNodesKit,
      ...ListKit,
      ...LinkKit,
      ...TocKit,
      ...MarkdownKit,
      ...DocumentTabsKit,
    ],
  });

  return (
    <div className="flex h-[740px] max-h-full w-full min-w-0 flex-col p-4">
      <EditorRoot editor={editor}>
        <DocumentTabsWorkspace className="min-h-0 flex-1 rounded-xl shadow-xs" />
      </EditorRoot>
    </div>
  );
}
