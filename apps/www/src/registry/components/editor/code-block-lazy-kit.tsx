'use client';

import { CodeBlockRules, keymap } from 'platejs';
import {
  CodeBlockPlugin,
  CodeHighlightPlugin,
  EditorElement,
  type EditorElementProps,
  nodeView,
} from 'platejs/react';
import * as React from 'react';

import { resolveCodeBlockLanguage } from './code-block-languages';
import {
  type LazyComponentLoader,
  createRetryableLoader,
} from './lazy-kit-helpers';

const loadDiagramCodeBlockRuntime = createRetryableLoader(
  () => import('./code-block-diagram-runtime')
);

export function createLazyCodeBlockKit(
  options: { lazy?: LazyComponentLoader } = {}
) {
  const lazy = options.lazy ?? React.lazy;
  const LazyDiagramCodeBlockElement = lazy(() =>
    loadDiagramCodeBlockRuntime().then((m) => ({
      default: m.DiagramCodeBlockElement,
    }))
  );

  function LazyCodeBlockElementShell(
    props: EditorElementProps<typeof CodeBlockPlugin>
  ) {
    return (
      <React.Suspense
        fallback={
          <EditorElement {...props} className="py-1">
            <pre
              className="overflow-x-auto rounded-md bg-muted/50 p-4 font-mono [font-feature-settings:'liga'_0,'calt'_0] text-sm leading-[normal] [tab-size:2] [font-variant-ligatures:none]"
              spellCheck={false}
            >
              <code className='[font-feature-settings:"liga"_0,"calt"_0] [font-variant-ligatures:none]'>
                {props.children}
              </code>
            </pre>
          </EditorElement>
        }
      >
        <LazyDiagramCodeBlockElement {...props} />
      </React.Suspense>
    );
  }

  return [
    CodeBlockPlugin.configure({
      inputRules: [
        CodeBlockRules.markdown({
          normalizeLanguage: resolveCodeBlockLanguage,
          on: 'space',
        }),
        CodeBlockRules.markdown({
          normalizeLanguage: resolveCodeBlockLanguage,
          on: 'break',
        }),
      ],
    }),
    nodeView({
      component: LazyCodeBlockElementShell,
      hydrate: 'eager',
      type: CodeBlockPlugin.key,
    }),
    keymap(CodeBlockPlugin.key, { toggle: { keys: 'mod+alt+digit8' } }),
    CodeHighlightPlugin,
  ];
}
