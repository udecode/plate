'use client';

import { cn } from 'cn';
import {
  span,
  decoration,
  definePlugin,
  draw,
  getPluginStore,
  isElementNode,
  type NodeJSON,
  ParagraphPlugin,
  pluginStoreFacet,
  provide,
  type ViewId,
} from 'platejs';
import {
  EditorElement,
  type EditorElementProps,
  EditorRoot,
  nodeView,
  useCreateEditor,
  useEditor,
  useEditorSelector,
  usePluginStore,
} from 'platejs/react';
import Prism, { type TokenStream } from 'prismjs';

import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { Toolbar, ToolbarButton } from '@/registry/components/editor/toolbar';

import { previewMdValue } from './values/preview-md-value';

import 'prismjs/components/prism-markdown.js';

const nodeText = (node: NodeJSON): string =>
  isElementNode(node) ? node.children.map(nodeText).join('') : node.text;

const PLACEHOLDER = 'Type ## heading, **bold**, or `code`...';

const MARKER_CLASS = 'font-normal text-muted-foreground not-italic';
const CODE_CLASS = 'bg-muted py-0.5 font-mono text-[0.875em]';
const LINK_CLASS =
  'font-medium text-foreground underline decoration-muted-foreground/50 underline-offset-4';
const URL_CLASS =
  'font-mono text-[0.875em] font-normal text-muted-foreground not-italic';

const INLINE_CLASSES: Readonly<Record<string, string>> = {
  bold: 'font-semibold text-foreground',
  italic: 'italic',
  strike: 'text-muted-foreground line-through',
};

const INLINE_GRAMMAR = Object.fromEntries(
  Object.entries(Prism.languages.markdown).filter(([type]) =>
    ['bold', 'code-snippet', 'italic', 'strike', 'url'].includes(type)
  )
);

// First match wins: `- - -` is a rule, not a list item.
const BLOCK_CLASSES: ReadonlyArray<readonly [RegExp, string]> = [
  [/^ {0,3}#\s/, 'mt-2 mb-1.5 text-2xl font-bold tracking-tight'],
  [/^ {0,3}##\s/, 'mt-5 mb-1 text-lg font-semibold tracking-tight'],
  [/^ {0,3}#{3,6}\s/, 'mt-4 mb-0.5 text-base font-semibold'],
  [
    /^\s*([*_-])(?:[\t ]*\1){2,}\s*$/,
    'my-3 overflow-x-clip text-muted-foreground after:-me-[100%] after:ms-3 after:inline-block after:h-px after:w-full after:bg-border after:align-middle',
  ],
  [
    /^>[\t ]*>/,
    'relative border-s-2 border-border ps-7 text-muted-foreground before:pointer-events-none before:absolute before:inset-y-0 before:start-3 before:w-0.5 before:bg-border',
  ],
  [/^>/, 'border-s-2 border-border ps-3.5 text-muted-foreground'],
  [/^\s*[*+-]\s/, 'ps-4.5 -indent-3'],
  [/^\s*\d+\.\s/, 'ps-5.5 -indent-4'],
];

function getMarkdownRanges(text: string) {
  const ranges: Array<{
    className: string;
    end: number;
    start: number;
    type: string;
  }> = [];
  let offset = 0;

  const paint = (length: number, type: string, className: string) => {
    if (length > 0 && className) {
      ranges.push({ className, end: offset + length, start: offset, type });
    }
    offset += length;
  };

  const walk = (stream: TokenStream, type: string, className: string) => {
    if (typeof stream === 'string') {
      paint(stream.length, type, className);
      return;
    }
    if (Array.isArray(stream)) {
      for (const token of stream) walk(token, type, className);
      return;
    }

    switch (stream.type) {
      case 'blockquote':
      case 'hr':
      case 'list':
      case 'operator':
      case 'punctuation': {
        paint(stream.length, 'marker', MARKER_CLASS);
        break;
      }
      case 'bold':
      case 'italic':
      case 'strike': {
        walk(
          stream.content,
          stream.type,
          cn(className, INLINE_CLASSES[stream.type])
        );
        break;
      }
      case 'code-snippet': {
        const ticks = text.startsWith('``', offset) ? 2 : 1;

        paint(ticks, 'marker', cn(CODE_CLASS, MARKER_CLASS, 'rounded-s ps-1'));
        paint(
          stream.length - ticks * 2,
          stream.type,
          cn(className, CODE_CLASS)
        );
        paint(ticks, 'marker', cn(CODE_CLASS, MARKER_CLASS, 'rounded-e pe-1'));
        break;
      }
      case 'content': {
        walk(stream.content, type, className);
        break;
      }
      case 'title': {
        // Prism leaves heading text untokenized and also matches `#tag`.
        const title = text.slice(offset, offset + stream.length);
        const level = /^#{1,6}(?=\s)/.exec(title)?.[0].length ?? 0;

        paint(level, 'marker', MARKER_CLASS);
        walk(
          Prism.tokenize(title.slice(level), INLINE_GRAMMAR),
          stream.type,
          cn(level > 0 && INLINE_CLASSES.bold, level === 1 && 'font-bold')
        );
        break;
      }
      case 'url': {
        for (const token of [stream.content].flat()) {
          if (typeof token === 'string') {
            paint(token.length, 'marker', MARKER_CLASS);
          } else if (token.type === 'content') {
            walk(token.content, stream.type, cn(LINK_CLASS, className));
          } else if (token.type === 'operator') {
            walk(token, stream.type, className);
          } else {
            paint(token.length, 'url-destination', URL_CLASS);
          }
        }
        break;
      }
      default: {
        paint(stream.length, type, className);
      }
    }
  };

  walk(Prism.tokenize(text, Prism.languages.markdown), 'text', '');

  return ranges;
}

type PreviewMarkdownState = {
  mode: 'preview' | 'raw';
};

const previewModeByView = new WeakMap<ViewId, PreviewMarkdownState['mode']>();

const BasePreviewMarkdownPlugin = definePlugin({
  build: () => [
    provide(pluginStoreFacet, {
      initialState: (): PreviewMarkdownState => ({ mode: 'preview' }),
      key: 'previewMarkdown',
    }),
    decoration({
      pluginKey: 'previewMarkdown',
      observe: ({ editor, id, refresh }) => {
        const store = getPluginStore(editor, PreviewMarkdownPlugin);
        previewModeByView.set(id, store.get('mode'));
        const stop = store.subscribe((next) => {
          previewModeByView.set(id, next.mode);
          refresh(null);
        });
        return () => {
          stop();
          previewModeByView.delete(id);
        };
      },
      block: (node, { id }) => {
        if (previewModeByView.get(id) !== 'preview') return [];
        const text = nodeText(node);
        return getMarkdownRanges(text).map(
          ({ className, end, start, type }) => ({
            kind: 'mark' as const,
            from: start,
            to: end,
            spec: draw({
              tag: 'span',
              className,
              attrs: { 'data-preview-markdown': type },
            }),
          })
        );
      },
    }),
  ],
  key: 'previewMarkdown',
});

const PreviewMarkdownPlugin =
  BasePreviewMarkdownPlugin as typeof BasePreviewMarkdownPlugin & {
    readonly __store?: PreviewMarkdownState;
  };

function PreviewMarkdownParagraph(props: EditorElementProps) {
  const isPreview = usePluginStore(PreviewMarkdownPlugin, 'mode') === 'preview';
  const isLast = useEditorSelector(
    ({ doc }) => {
      const end = doc.size();
      return (
        end > 0 && doc.blocks(span(end - 1, end))[0]?.node === props.element
      );
    },
    { dependsOn: 'document' }
  );
  const text = nodeText(props.element);

  return (
    <EditorElement
      {...props}
      {...{
        'data-placeholder':
          isPreview && isLast && !text ? PLACEHOLDER : undefined,
      }}
      className={cn(
        'py-1',
        isPreview
          ? BLOCK_CLASSES.find(([pattern]) => pattern.test(text))?.[1]
          : 'font-mono text-sm leading-relaxed [font-variant-ligatures:none]',
        'data-placeholder:before:pointer-events-none data-placeholder:before:absolute data-placeholder:before:text-muted-foreground data-placeholder:has-[br]:before:content-[attr(data-placeholder)] print:data-placeholder:before:hidden'
      )}
    />
  );
}

function PreviewMarkdownModeToggle() {
  const editor = useEditor();
  const mode = usePluginStore(PreviewMarkdownPlugin, 'mode');

  return (
    <div
      aria-label="Markdown view"
      className="flex items-center gap-0.5 rounded-lg bg-muted p-0.5"
      role="group"
    >
      {(['preview', 'raw'] as const).map((value) => (
        <ToolbarButton
          key={value}
          className="h-6 rounded-md px-2.5 text-xs font-medium text-foreground/75 hover:bg-transparent hover:text-foreground data-[state=on]:bg-background data-[state=on]:text-foreground data-[state=on]:shadow-xs dark:data-[state=on]:bg-input/60"
          pressed={mode === value}
          onClick={() =>
            getPluginStore(editor, PreviewMarkdownPlugin).set({ mode: value })
          }
        >
          {value === 'preview' ? 'Preview' : 'Raw'}
        </ToolbarButton>
      ))}
    </div>
  );
}

export default function PreviewMdDemo() {
  const editor = useCreateEditor({
    initialValue: previewMdValue,
    plugins: [
      ParagraphPlugin,
      nodeView({
        component: PreviewMarkdownParagraph,
        type: ParagraphPlugin.key,
      }),
      PreviewMarkdownPlugin,
    ],
  });

  return (
    <EditorRoot editor={editor}>
      <EditorFrame className="h-[540px]">
        <Toolbar
          className="border-b px-3 py-1 sm:ps-[max(clamp(24px,12.5%,64px),calc(50%-350px))] sm:pe-[max(clamp(52px,12.5%,64px),calc(50%-350px))]"
          data-editor-keep-selection-visible=""
          data-slot="fixed-toolbar"
        >
          <PreviewMarkdownModeToggle />
        </Toolbar>
        <EditorContainer>
          <Editor aria-label="Markdown document" />
        </EditorContainer>
      </EditorFrame>
    </EditorRoot>
  );
}
