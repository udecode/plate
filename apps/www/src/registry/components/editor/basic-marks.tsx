'use client';

import {
  BoldRules,
  CodeRules,
  HighlightRules,
  ItalicRules,
  MarkComboRules,
  ScriptRules,
  StrikethroughRules,
  keymap,
} from 'platejs';
import {
  BoldPlugin,
  CodePlugin,
  HighlightPlugin,
  ItalicPlugin,
  KbdPlugin,
  ScriptPlugin,
  StrikethroughPlugin,
  UnderlinePlugin,
  scriptToggle,
  markView,
} from 'platejs/react';

import { CodeLeaf } from '@/registry/components/editor/code';
import { HighlightLeaf } from '@/registry/components/editor/highlight';
import { KbdLeaf } from '@/registry/components/editor/kbd';

export const BasicMarksKit = [
  BoldPlugin.configure({
    inputRules: [
      BoldRules.markdown({ variant: '*' }),
      BoldRules.markdown({ variant: '_' }),
      MarkComboRules.markdown({ variant: 'boldItalic' }),
      MarkComboRules.markdown({ variant: 'boldUnderline' }),
      MarkComboRules.markdown({ variant: 'boldItalicUnderline' }),
      MarkComboRules.markdown({ variant: 'italicUnderline' }),
    ],
  }),
  ItalicPlugin.configure({
    inputRules: [
      ItalicRules.markdown({ variant: '*' }),
      ItalicRules.markdown({ variant: '_' }),
    ],
  }),
  UnderlinePlugin,
  CodePlugin.configure({ inputRules: [CodeRules.markdown()] }),
  markView({ mark: CodePlugin.key, spec: () => CodeLeaf.domSpec() }),
  keymap(CodePlugin.key, { toggle: { keys: 'mod+e' } }),
  StrikethroughPlugin.configure({
    inputRules: [StrikethroughRules.markdown()],
  }),
  keymap(StrikethroughPlugin.key, { toggle: { keys: 'mod+shift+x' } }),
  ScriptPlugin.configure({
    inputRules: [
      ScriptRules.markdown({ value: 'sub' }),
      ScriptRules.markdown({ value: 'sup' }),
    ],
  }),
  keymap(ScriptPlugin.key, {
    subscript: {
      // macOS Safari reserves Cmd+, for Settings; literal key aliases cover
      // iPadOS hardware keyboards that dispatch an empty event.code.
      keys: [
        'mod+shift+comma',
        'mod+shift+<',
        'mod+shift+,',
        'mod+comma',
        'mod+,',
      ],
      handler: ({ editor }) => {
        scriptToggle(editor, 'sub');
      },
    },
    superscript: {
      keys: ['mod+period', 'mod+.'],
      handler: ({ editor }) => {
        scriptToggle(editor, 'sup');
      },
    },
  }),
  HighlightPlugin.configure({
    inputRules: [HighlightRules.markdown({ variant: '==' })],
  }),
  markView({ mark: HighlightPlugin.key, spec: () => HighlightLeaf.domSpec() }),
  keymap(HighlightPlugin.key, { toggle: { keys: 'ctrl+shift+h' } }),
  KbdPlugin,
  markView({ mark: KbdPlugin.key, spec: () => KbdLeaf.domSpec() }),
] as const;
