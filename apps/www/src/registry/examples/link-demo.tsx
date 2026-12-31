'use client';

import type { NodeJSON } from 'platejs';
import { EditorRoot, useCreateEditor } from 'platejs/react';

import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import {
  BookmarkKit,
  BookmarkToolbarButton,
} from '@/registry/components/editor/bookmark-toolbar-button';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { LinkKit } from '@/registry/components/editor/link';
import { LinkToolbarButton } from '@/registry/components/editor/link-toolbar-button';
import { Toolbar } from '@/registry/components/editor/toolbar';

const linkDemoValue: readonly NodeJSON[] = [
  {
    children: [{ text: 'Docs migration brief' }],
    level: 1,
    type: 'heading',
  },
  {
    children: [
      { bold: true, text: 'Owner' },
      { text: ' Docs Platform · ' },
      { bold: true, text: 'Cutover' },
      { text: ' Thursday, 14:00 UTC · ' },
      { bold: true, text: 'Status' },
      { text: ' redirects staged on preview' },
    ],
    type: 'paragraph',
  },
  {
    children: [
      { text: 'Jump to: ' },
      {
        children: [{ text: 'Rollout checklist' }],
        type: 'link',
        url: '#rollout_checklist',
      },
      { text: ' · ' },
      {
        children: [{ text: 'Rollback plan' }],
        type: 'link',
        url: '#rollback_plan',
      },
      { text: ' · ' },
      {
        children: [{ text: 'Open risks' }],
        type: 'link',
        url: '#open_risks',
      },
    ],
    type: 'paragraph',
  },
  {
    bookmark: 'summary',
    children: [{ text: 'Summary' }],
    level: 2,
    type: 'heading',
  },
  {
    children: [
      {
        text: 'We are moving 214 help center articles into the main docs. Every article gets a permanent home under ',
      },
      { children: [{ text: '/docs' }], type: 'link', url: '/docs' },
      { text: ', and the new ' },
      {
        children: [{ text: 'link guide' }],
        type: 'link',
        url: '/docs/link',
      },
      { text: ' is the template the other pages follow.' },
    ],
    type: 'paragraph',
  },
  {
    children: [
      { text: 'After cutover, ' },
      {
        children: [{ text: 'platejs.org' }],
        type: 'link',
        url: 'https://platejs.org',
      },
      {
        text: ' is the single entry point. The legacy help subdomain serves only 301 redirects.',
      },
    ],
    type: 'paragraph',
  },
  {
    children: [
      {
        children: [
          {
            text: 'From review: every link must make sense on its own. No "click here", no bare "docs". See ',
          },
          {
            children: [{ text: 'WCAG 2.2: Link Purpose (In Context)' }],
            target: '_blank',
            type: 'link',
            url: 'https://www.w3.org/WAI/WCAG22/Understanding/link-purpose-in-context.html',
          },
          { text: '.' },
        ],
        type: 'paragraph',
      },
    ],
    type: 'blockquote',
  },
  {
    bookmark: 'rollout_checklist',
    children: [{ text: 'Rollout checklist' }],
    level: 2,
    type: 'heading',
  },
  {
    children: [
      { bold: true, text: 'Mon' },
      {
        text: ' Freeze edits in the legacy CMS and export the final snapshot.',
      },
    ],
    type: 'paragraph',
  },
  {
    children: [
      { bold: true, text: 'Tue' },
      {
        text: ' Run the link audit: 3,180 internal links, 41 still point at retired anchors. Map each one from ',
      },
      { code: true, text: '/help/*' },
      { text: ' to ' },
      { code: true, text: '/docs/*' },
      { text: '.' },
    ],
    type: 'paragraph',
  },
  {
    children: [
      { bold: true, text: 'Wed' },
      {
        text: ' Ship redirects to preview and spot-check the 50 pages with the most traffic.',
      },
    ],
    type: 'paragraph',
  },
  {
    children: [
      { bold: true, text: 'Thu' },
      {
        text: ' Flip DNS at 14:00 UTC, purge the CDN, and watch 404s for one hour.',
      },
    ],
    type: 'paragraph',
  },
  {
    children: [
      { bold: true, text: 'Fri' },
      {
        text: ' Verify Search Console crawl logs, archive the redirect diff, and retire the staging mirror.',
      },
    ],
    type: 'paragraph',
  },
  {
    children: [
      {
        text: 'External links open in a new tab with ',
      },
      { code: true, text: 'rel="noopener"' },
      { text: ', per ' },
      {
        children: [{ text: "MDN's reference for the anchor element" }],
        target: '_blank',
        type: 'link',
        url: 'https://developer.mozilla.org/en-US/docs/Web/HTML/Element/a',
      },
      {
        text: '. Every internal redirect preserves hash fragments so deep bookmarks keep landing on the right heading.',
      },
    ],
    type: 'paragraph',
  },
  {
    bookmark: 'rollback_plan',
    children: [{ text: 'Rollback plan' }],
    level: 2,
    type: 'heading',
  },
  {
    children: [
      { text: 'Roll back if 404s pass ' },
      { bold: true, text: '0.5% of page views' },
      {
        text: ' or search traffic drops more than 10% in the first hour.',
      },
    ],
    type: 'paragraph',
  },
  {
    children: [
      { bold: true, text: '1.' },
      { text: ' Revert the DNS change. TTL is 60 seconds.' },
    ],
    type: 'paragraph',
  },
  {
    children: [
      { bold: true, text: '2.' },
      {
        text: ' Re-enable the legacy help center from the Wednesday snapshot.',
      },
    ],
    type: 'paragraph',
  },
  {
    children: [
      { bold: true, text: '3.' },
      { text: ' Pause the redirect deploy and post in ' },
      { code: true, text: '#docs-launch' },
      { text: '.' },
    ],
    type: 'paragraph',
  },
  {
    children: [
      {
        text: 'The on-call docs engineer decides. Rolling back needs no sign-off; rolling forward again does.',
      },
    ],
    type: 'paragraph',
  },
  {
    bookmark: 'open_risks',
    children: [{ text: 'Open risks' }],
    level: 2,
    type: 'heading',
  },
  {
    children: [
      { bold: true, text: 'In-app help links.' },
      {
        text: ' 12 anchors change names. They are in the redirect table from the ',
      },
      {
        children: [{ text: 'Tuesday audit' }],
        type: 'link',
        url: '#rollout_checklist',
      },
      { text: '.' },
    ],
    type: 'paragraph',
  },
  {
    children: [
      { bold: true, text: 'Search ranking.' },
      {
        text: ' Expect a dip for one to two weeks while crawlers re-index the new paths.',
      },
    ],
    type: 'paragraph',
  },
  {
    children: [
      {
        italic: true,
        text: 'To cite a section, select text and press Cmd/Ctrl+K, then pick a bookmark or heading.',
      },
    ],
    type: 'paragraph',
  },
];

export default function LinkDemo() {
  const editor = useCreateEditor({
    initialValue: linkDemoValue,
    plugins: [...BasicBlocksKit, ...BasicMarksKit, ...BookmarkKit, ...LinkKit],
  });

  return (
    <div className="h-[520px]">
      <EditorRoot editor={editor}>
        <EditorFrame>
          <Toolbar className="border-b p-1" data-slot="fixed-toolbar">
            <LinkToolbarButton />
            <BookmarkToolbarButton />
          </Toolbar>
          <EditorContainer>
            <Editor className="[&_h1:first-child]:mt-0" />
          </EditorContainer>
        </EditorFrame>
      </EditorRoot>
    </div>
  );
}
