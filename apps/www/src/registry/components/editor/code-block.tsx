'use client';

import { cn } from 'cn';
import {
  type CodeHighlightLowlight,
  type Editor,
  type ElementNode,
  ElementApi,
} from 'platejs';
import { CodeHighlightPlugin } from 'platejs/react';
import * as React from 'react';

import {
  CodeBlockContainer,
  type CodeBlockElementProps,
  createCodeBlockPlugin,
} from '@/registry/components/editor/code-block-container';
import {
  createCodeBlockLowlight,
  loadCodeBlockLanguage,
} from '@/registry/components/editor/code-block-lowlight';

const readRegister = (lowlight: CodeHighlightLowlight | null | undefined) =>
  lowlight && 'register' in lowlight && typeof lowlight.register === 'function'
    ? lowlight.register
    : undefined;

const cloneLowlightReference = (
  latest: CodeHighlightLowlight
): CodeHighlightLowlight => {
  const proto = Object.getPrototypeOf(latest);

  return proto === Object.prototype || proto === null
    ? { ...latest }
    : Object.assign(Object.create(proto), latest);
};

const isInsideTableCell = (editor: Editor, element: ElementNode): boolean => {
  const path = editor.read.nodes.path(element);

  if (!path) return false;

  return Boolean(
    editor.read.nodes.above({
      at: path,
      match: (node) =>
        ElementApi.isElement(node) &&
        (node.type === 'tableCell' ||
          node.type === 'tableHeaderCell' ||
          node.type === 'td' ||
          node.type === 'th'),
    })
  );
};

export function CodeBlockElement({
  addon,
  defaultLineWrap = false,
  showLanguageLabel = true,
  ...props
}: CodeBlockElementProps) {
  const [lineWrap, setLineWrap] = React.useState(
    () => defaultLineWrap || isInsideTableCell(props.editor, props.element)
  );

  React.useEffect(() => {
    const highlight = props.editor.plugin(CodeHighlightPlugin);

    if (!highlight.installed) return undefined;

    let cancelled = false;

    const ensureLanguageLoaded = () => {
      const { defaultLanguage, lowlight: currentLowlight } =
        highlight.store.get();
      const language = props.element.language || defaultLanguage;

      if (
        !language ||
        !currentLowlight ||
        currentLowlight.registered(language)
      ) {
        return;
      }

      const currentRegister = readRegister(currentLowlight);

      if (!currentRegister) return;

      void loadCodeBlockLanguage(currentLowlight, language).then(() => {
        if (cancelled || !currentLowlight.registered(language)) return;

        const latest = highlight.store.get().lowlight;

        if (!latest || readRegister(latest) !== currentRegister) return;

        highlight.store.set({ lowlight: cloneLowlightReference(latest) });
      });
    };

    ensureLanguageLoaded();

    const unsubscribe = highlight.store.subscribe(ensureLanguageLoaded);

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [props.editor, props.element.language]);

  return (
    <CodeBlockContainer
      addon={addon}
      elementProps={props}
      lineWrap={lineWrap}
      onLineWrapChange={setLineWrap}
      showLanguageLabel={showLanguageLabel}
    >
      <pre
        className={cn(
          'px-4 pt-9 pb-4 font-mono text-sm leading-[normal] [--node-selection-tint:transparent] [contain:style] [font-feature-settings:"liga"_0,"calt"_0] [font-variant-ligatures:none] [tab-size:2] group-data-[code-block-header]/code-block:p-4 print:break-inside-avoid',
          lineWrap ? 'whitespace-pre-wrap wrap-break-word' : 'overflow-x-auto'
        )}
        spellCheck={false}
      >
        <code className='[font-feature-settings:"liga"_0,"calt"_0] [font-variant-ligatures:none]'>
          {props.children}
        </code>
      </pre>
    </CodeBlockContainer>
  );
}

const lowlight = createCodeBlockLowlight();

export const CodeBlockKit = [
  createCodeBlockPlugin(CodeBlockElement),
  CodeHighlightPlugin.configure({
    initialState: { lowlight },
  }),
];
