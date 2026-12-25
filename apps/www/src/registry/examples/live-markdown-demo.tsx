'use client';

import {
  EditorRoot,
  ParagraphPlugin,
  useCreateEditor,
  nodeView,
} from 'platejs/react';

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
    // Reveal `**Thursday**` in frame 1 without focusing the DOM or opening mobile keyboards.
    initialSelection: {
      anchor: { offset: 14, path: [1, 0] },
      focus: { offset: 14, path: [1, 0] },
    },
    initialValue: liveMdValue,
    plugins: [
      ParagraphPlugin,
      nodeView({
        spec: () => ParagraphElement.domSpec(),
        type: ParagraphPlugin.key,
      }),
      ...LiveMarkdownKit,
    ],
  });

  return (
    <EditorRoot editor={editor}>
      <EditorFrame className="h-[640px] in-data-[block-preview]:h-full">
        <Toolbar
          className="border-b px-3 py-1 sm:ps-[max(clamp(24px,12.5%,64px),calc(50%-350px))] sm:pe-[max(clamp(52px,12.5%,64px),calc(50%-350px))]"
          data-editor-keep-selection-visible=""
          data-slot="fixed-toolbar"
        >
          <LiveMarkdownModeToolbarButton />
        </Toolbar>
        <EditorContainer>
          <Editor
            aria-label="Offline sync ship checklist"
            className="*:data-[live-markdown-mode=live]:last:has-[br]:relative *:data-[live-markdown-mode=live]:last:has-[br]:before:pointer-events-none *:data-[live-markdown-mode=live]:last:has-[br]:before:absolute *:data-[live-markdown-mode=live]:last:has-[br]:before:inset-x-0 *:data-[live-markdown-mode=live]:last:has-[br]:before:text-muted-foreground/80 *:data-[live-markdown-mode=live]:last:has-[br]:before:content-['Click_any_formatted_word_to_reveal_its_Markdown,_or_type_**bold**...'] print:*:data-[live-markdown-mode=live]:last:has-[br]:before:hidden"
          />
        </EditorContainer>
      </EditorFrame>
    </EditorRoot>
  );
}
