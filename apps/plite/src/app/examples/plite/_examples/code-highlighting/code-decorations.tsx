'use client';

import { type Path, SetNodes, isElementNode, nodeText } from 'platejs';
import type { Decoration, DecorationSource } from 'platejs/react';
import type { ChangeEvent, SelectHTMLAttributes } from 'react';

import {
  NativeSelect,
  NativeSelectOption,
} from '@/components/ui/native-select';
import { cn } from '@/utils/cn';

import type { CodeBlockElement, CustomEditor } from '../custom-types.d';
import { normalizeTokens } from '../utils/normalize-tokens';
import { Prism } from '../utils/prism-runtime';
import { CodeBlockType } from './fixtures';

const collectCodeTextRanges = (
  text: string,
  path: Path,
  language = 'jsx'
): Decoration[] => {
  const grammar = Prism.languages[language];

  if (!grammar) {
    return [];
  }

  const tokens = Prism.tokenize(text, grammar);
  const normalizedTokens = normalizeTokens(tokens);
  const ranges: Decoration[] = [];
  let start = 0;

  normalizedTokens.forEach((lineTokens, lineIndex) => {
    for (const token of lineTokens) {
      const { length } = token.content;
      if (!length) {
        continue;
      }

      const end = start + length;

      ranges.push({
        attributes: {
          className: cn('token', token.types),
          'data-token': true,
        },
        key: `code:${path.join('.')}:${start}:${end}`,
        range: {
          anchor: { path, offset: start },
          focus: { path, offset: end },
        },
      });

      start = end;
    }

    if (lineIndex < normalizedTokens.length - 1) {
      start += 1;
    }
  });

  return ranges;
};

const LanguageSelect = (
  props: Omit<SelectHTMLAttributes<HTMLSelectElement>, 'size'> & {
    value?: string;
    onChange: (event: ChangeEvent<HTMLSelectElement>) => void;
  }
) => (
  <div className="absolute top-[5px] right-[5px] z-10" contentEditable={false}>
    <NativeSelect data-test-id="language-select" {...props}>
      <NativeSelectOption value="css">CSS</NativeSelectOption>
      <NativeSelectOption value="html">HTML</NativeSelectOption>
      <NativeSelectOption value="java">Java</NativeSelectOption>
      <NativeSelectOption value="javascript">JavaScript</NativeSelectOption>
      <NativeSelectOption value="jsx">JSX</NativeSelectOption>
      <NativeSelectOption value="markdown">Markdown</NativeSelectOption>
      <NativeSelectOption value="php">PHP</NativeSelectOption>
      <NativeSelectOption value="python">Python</NativeSelectOption>
      <NativeSelectOption value="sql">SQL</NativeSelectOption>
      <NativeSelectOption value="tsx">TSX</NativeSelectOption>
      <NativeSelectOption value="typescript">TypeScript</NativeSelectOption>
    </NativeSelect>
  </div>
);

export const codeHighlightingSource = {
  id: 'code-highlighting',
  read: ({ editor, entry: [node, path] }) => {
    if (!isElementNode(node) || node.type !== CodeBlockType) return [];
    const { language } = node as CodeBlockElement;
    const textPath = [...path, 0];
    return [
      {
        at: path,
        block: true,
        key: `language:${path.join('.')}:${language}`,
        kind: 'widget',
        render: () => (
          <LanguageSelect
            onChange={(e) => {
              editor.update((tx) => {
                tx.run(SetNodes, {
                  options: { at: node },
                  props: { language: e.target.value },
                });
              });
            }}
            value={language}
          />
        ),
        side: -1,
      },
      ...collectCodeTextRanges(nodeText(node), textPath, language),
    ];
  },
} satisfies DecorationSource<CustomEditor>;
