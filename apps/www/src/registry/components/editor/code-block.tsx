'use client';

import { cn } from 'cn';
import {
  type CodeHighlightLowlight,
  CodeHighlightPlugin,
  type CodeHighlightPluginState,
  type Editor,
  elementOf,
  findAbove,
  getPluginStore,
  hasPlugin,
  type NodeKey,
} from 'platejs';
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

const isInsideTableCell = (editor: Editor, nodeKey: NodeKey): boolean => {
  const block = elementOf(editor, nodeKey);
  if (!block) return false;

  return Boolean(
    findAbove(
      editor,
      (node) =>
        node.type === 'tableCell' ||
        node.type === 'tableHeaderCell' ||
        node.type === 'td' ||
        node.type === 'th',
      { assoc: 1, pos: block.at, root: block.root }
    )
  );
};

export function CodeBlockElement({
  addon,
  defaultLineWrap = false,
  showLanguageLabel = true,
  ...props
}: CodeBlockElementProps) {
  const [lineWrap, setLineWrap] = React.useState(
    () => defaultLineWrap || isInsideTableCell(props.editor, props.nodeKey)
  );

  React.useEffect(() => {
    if (!hasPlugin(props.editor, CodeHighlightPlugin)) return undefined;

    let cancelled = false;

    const ensureLanguageLoaded = () => {
      const store = getPluginStore(props.editor, CodeHighlightPlugin);
      const { defaultLanguage, lowlight: currentLowlight } =
        store.get() as unknown as CodeHighlightPluginState;
      const language =
        (typeof props.element.language === 'string'
          ? props.element.language
          : undefined) || defaultLanguage;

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

        const latest = (store.get() as unknown as CodeHighlightPluginState)
          .lowlight;

        if (!latest || readRegister(latest) !== currentRegister) return;

        store.set({
          lowlight: cloneLowlightReference(latest),
        });
      });
    };

    ensureLanguageLoaded();

    const unsubscribe = getPluginStore(
      props.editor,
      CodeHighlightPlugin
    ).subscribe(ensureLanguageLoaded);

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
          'p-4 font-mono text-sm leading-[normal] [--node-selection-tint:transparent] [contain:style] [font-feature-settings:"liga"_0,"calt"_0] [font-variant-ligatures:none] [tab-size:2] print:break-inside-avoid',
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
