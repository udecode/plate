'use client';

import type { EditorDocumentValue } from 'platejs';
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

const INITIAL_DOCUMENT_TABS_VALUE: EditorDocumentValue = {
  children: [
    {
      children: [{ text: 'Q3 Platform Launch Specification' }],
      id: 'h-overview',
      level: 1,
      type: 'heading',
    },
    {
      children: [
        {
          text: 'Organize complex specs into up to three levels of navigable tabs and subtabs with per-tab URLs, independent Pageless or Paged layouts, and scoped Markdown/HTML exports. Jump straight to ',
        },
        {
          children: [{ text: 'API Contract' }],
          type: 'link',
          url: '?tab=api-contract',
        },
        { text: ' or review the ' },
        {
          children: [{ text: 'Launch Checklist' }],
          type: 'link',
          url: '?tab=launch',
        },
        { text: '.' },
      ],
      type: 'paragraph',
    },
    {
      children: [{ text: 'Goals & Scope' }],
      id: 'h-goals',
      level: 2,
      type: 'heading',
    },
    {
      children: [
        {
          text: 'Each tab owns an isolated Plite content root while sharing one undo stack, one sync room, and closed-schema validation. Deleting a tab and pressing Cmd/Ctrl+Z restores both its manifest entry and full content.',
        },
      ],
      type: 'paragraph',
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
        childRoots: { content: 'tab:architecture' },
        children: [{ text: '' }],
        iconEmoji: '🧱',
        layout: 'paged',
        pageMargins: 72,
        pagePreset: 'letter',
        parentTabId: 'main',
        tabId: 'architecture',
        title: 'Architecture',
        type: 'documentTab',
      },
      {
        childRoots: { content: 'tab:api-contract' },
        children: [{ text: '' }],
        iconEmoji: '📋',
        layout: 'paged',
        pageMargins: 56,
        pagePreset: 'a4',
        parentTabId: 'architecture',
        tabId: 'api-contract',
        title: 'API Contract',
        type: 'documentTab',
      },
      {
        childRoots: { content: 'tab:launch' },
        children: [{ text: '' }],
        iconEmoji: '🚀',
        layout: 'pageless',
        tabId: 'launch',
        title: 'Launch Checklist',
        type: 'documentTab',
      },
    ],
    'tab:api-contract': [
      {
        children: [{ text: 'API Contract (Level 3 Subtab · A4 Paged)' }],
        id: 'h-api-title',
        level: 1,
        type: 'heading',
      },
      {
        children: [
          {
            text: 'This third-level subtab renders in A4 Paged mode independently from the Pageless Overview tab. Use the header toggle to switch layouts without losing focus or selection.',
          },
        ],
        type: 'paragraph',
      },
      {
        children: [{ text: 'Wire-Level Tab Access' }],
        id: 'h-api-acl',
        level: 2,
        type: 'heading',
      },
      {
        children: [
          {
            text: 'Server-side tabAccess policies filter restricted tabs and their descendant subtabs before bytes leave SyncServer, strip denied entries from the tab manifest, and omit private tabs from /llms.txt feeds.',
          },
        ],
        type: 'paragraph',
      },
    ],
    'tab:architecture': [
      {
        children: [
          { text: 'Multi-Root Architecture (Level 2 Subtab · Letter Paged)' },
        ],
        id: 'h-arch-title',
        level: 1,
        type: 'heading',
      },
      {
        children: [
          {
            text: 'Tab metadata lives in the optional closed-schema doc-tabs named root. Secondary tab bodies live in exclusive tab:<id> content roots so Ctrl+A Delete on Tab 1 never deletes sibling tabs.',
          },
        ],
        type: 'paragraph',
      },
      {
        children: [{ text: 'Layout Isolation' }],
        id: 'h-arch-layout',
        level: 2,
        type: 'heading',
      },
      {
        children: [
          {
            text: 'This tab uses Letter Paged mode while Overview stays Pageless. See ',
          },
          {
            children: [{ text: 'Overview' }],
            type: 'link',
            url: '?tab=main',
          },
          { text: ' or drill down into ' },
          {
            children: [{ text: 'API Contract' }],
            type: 'link',
            url: '?tab=api-contract',
          },
          { text: '.' },
        ],
        type: 'paragraph',
      },
    ],
    'tab:launch': [
      {
        children: [{ text: 'Launch Checklist (Top-Level Tab · Pageless)' }],
        id: 'h-launch-title',
        level: 1,
        type: 'heading',
      },
      {
        children: [
          {
            text: 'Export only this tab as Markdown/HTML or export All tabs as a ZIP bundle with rewritten relative cross-tab links.',
          },
        ],
        type: 'paragraph',
      },
      {
        children: [{ text: 'Verification Gates' }],
        id: 'h-launch-gates',
        level: 2,
        type: 'heading',
      },
      {
        children: [
          {
            text: 'Every tab maintains its own heading outline in the left rail and deep-links cleanly via ?tab=launch.',
          },
        ],
        type: 'paragraph',
      },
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
    <div className="p-4">
      <EditorRoot editor={editor}>
        <DocumentTabsWorkspace />
      </EditorRoot>
    </div>
  );
}
