'use client';

import { ParagraphPlugin } from 'platejs';
import { EditorRoot, nodeView, useCreateEditor } from 'platejs/react';

import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import {
  LiveMarkdownKit,
  LiveMarkdownModeToolbarButton,
} from '@/registry/components/editor/live-markdown';
import { ParagraphElement } from '@/registry/components/editor/paragraph';
import { Toolbar } from '@/registry/components/editor/toolbar';

import { liveMdValue } from './values/live-md-value';

export default function LiveMarkdownDemo() {
  const editor = useCreateEditor({
    initialValue: liveMdValue,
    plugins: [
      ParagraphPlugin,
      nodeView({
        component: ParagraphElement,
        type: ParagraphPlugin.key,
      }),
      ...LiveMarkdownKit,
    ],
  });

  return (
    <EditorRoot editor={editor}>
      <EditorFrame className="h-[640px] in-data-[block-preview]:h-full">
        <Toolbar
          className="flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b px-3 py-1 sm:ps-[max(clamp(24px,12.5%,64px),calc(50%-350px))] sm:pe-[max(clamp(52px,12.5%,64px),calc(50%-350px))]"
          data-editor-keep-selection-visible=""
          data-slot="fixed-toolbar"
        >
          <LiveMarkdownModeToolbarButton />
          <span
            className="min-w-0 text-xs text-muted-foreground"
            data-slot="live-markdown-cue"
          >
            Click any formatted word to reveal its Markdown
          </span>
        </Toolbar>
        <EditorContainer>
          <Editor
            aria-label="Offline sync ship checklist"
            className="*:data-[live-markdown-mode=live]:last:has-[br]:relative *:data-[live-markdown-mode=live]:last:has-[br]:before:pointer-events-none *:data-[live-markdown-mode=live]:last:has-[br]:before:absolute *:data-[live-markdown-mode=live]:last:has-[br]:before:inset-x-0 *:data-[live-markdown-mode=live]:last:has-[br]:before:text-muted-foreground *:data-[live-markdown-mode=live]:last:has-[br]:before:content-['Type_**bold**,_a_heading,_or_a_task...'] print:*:data-[live-markdown-mode=live]:last:has-[br]:before:hidden"
          />
        </EditorContainer>
      </EditorFrame>
    </EditorRoot>
  );
}
