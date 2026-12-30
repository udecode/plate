'use client';

import {
  BoldPlugin,
  BoldRules,
  CodePlugin,
  CodeRules,
  codeToggle,
  domLeafSpecFacet,
  draw,
  HighlightPlugin,
  HighlightRules,
  highlightToggle,
  ItalicPlugin,
  ItalicRules,
  KbdPlugin,
  keymap,
  MarkComboRules,
  provide,
  ScriptPlugin,
  ScriptRules,
  scriptToggle,
  StrikethroughPlugin,
  StrikethroughRules,
  strikethroughToggle,
  UnderlinePlugin,
} from 'platejs';

import {
  CODE_LEAF_DOM_SPEC,
  HIGHLIGHT_DOM_SPEC,
  KBD_LEAF_DOM_SPEC,
} from '@/registry/components/editor/basic-marks-spec';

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
  provide(domLeafSpecFacet, {
    renderer: (value) => (value ? draw(CODE_LEAF_DOM_SPEC.tags[0]) : null),
    type: CodePlugin.key,
  }),
  keymap(CodePlugin.key, {
    toggle: {
      handler: ({ editor }) => {
        codeToggle(editor);
      },
      keys: 'mod+e',
    },
  }),
  StrikethroughPlugin.configure({
    inputRules: [StrikethroughRules.markdown()],
  }),
  keymap(StrikethroughPlugin.key, {
    toggle: {
      handler: ({ editor }) => {
        strikethroughToggle(editor);
      },
      keys: 'mod+shift+x',
    },
  }),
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
        'mod+shift+,',
        'mod+shift+comma',
        'mod+shift+<',
        'mod+,',
        'mod+comma',
      ],
      handler: ({ editor }) => {
        scriptToggle(editor, 'sub');
      },
    },
    superscript: {
      keys: ['mod+.', 'mod+period'],
      handler: ({ editor }) => {
        scriptToggle(editor, 'sup');
      },
    },
  }),
  HighlightPlugin.configure({
    inputRules: [HighlightRules.markdown({ variant: '==' })],
  }),
  provide(domLeafSpecFacet, {
    renderer: (value) => (value ? draw(HIGHLIGHT_DOM_SPEC.tags[0]) : null),
    type: HighlightPlugin.key,
  }),
  keymap(HighlightPlugin.key, {
    toggle: {
      handler: ({ editor }) => {
        highlightToggle(editor);
      },
      keys: 'ctrl+shift+h',
    },
  }),
  KbdPlugin,
  provide(domLeafSpecFacet, {
    renderer: (value) => (value ? draw(KBD_LEAF_DOM_SPEC.tags[0]) : null),
    type: KbdPlugin.key,
  }),
] as const;
