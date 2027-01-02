'use client';

import { CodeBlockPlugin, CodeBlockRules, keymap } from 'platejs';
import {
  EditorElement,
  type EditorElementProps,
  nodeView,
} from 'platejs/react';

import { CodeBlockHighlightKit } from './code-block-highlight';
import { resolveCodeBlockLanguage } from './code-block-languages';
import { type LazyComponentLoader, lazyElement } from './lazy-kit-helpers';

export function createLazyCodeBlockKit(
  options: { lazy?: LazyComponentLoader } = {}
) {
  const LazyCodeBlockElementShell = lazyElement<EditorElementProps>(
    async () => {
      const mod = await import('./code-block-diagram-runtime');
      return { default: mod.DiagramCodeBlockElement };
    },
    (props) => (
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
    ),
    options.lazy
  );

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
      type: CodeBlockPlugin.key,
    }),
    keymap(CodeBlockPlugin.key, { toggle: { keys: 'mod+alt+digit8' } }),
    ...CodeBlockHighlightKit,
  ];
}
